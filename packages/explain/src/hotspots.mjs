// `hotspots` -- where change and structure meet, from git history (row 6.30),
// and which files change together without depending on each other (6.31).
//
// A static ranking -- size times fan-in -- names the files that are big and
// widely used. Most of those are fine: a large, stable module that everything
// imports is a foundation, not a problem. The files that cost a team are the
// ones that are complicated AND keep changing, which is the method of Adam
// Tornhill's "Your Code as a Crime Scene" and of code-maat: a hotspot is churn
// multiplied by complexity. Fan-in is kept as the third factor, because a
// churning file that forty others import puts all forty at risk on every edit.
//
// Change coupling is the other half. Two files that keep changing in the same
// commits are coupled whatever the import graph says. When the scan records
// no dependency between them, that coupling is HIDDEN: a reader of the
// architecture diagram cannot see it, and a static tool cannot find it. That
// is the finding a map of imports structurally cannot give.
//
// Everything here is a pure function of the history and the scan it is handed,
// so the tests drive it with a fixed history. Nothing is estimated: every
// number is a count, a sum, or a ratio of counts, the formula is in the
// report, and every input this could not establish is a recorded gap.

const asArray = (value) => (Array.isArray(value) ? value : []);

/**
 * @typedef {{minRevisions: number, maxChangeset: number, minCouplingRevisions: number,
 *            minSharedRevisions: number, minCouplingDegree: number}} HotspotSettings
 */

/**
 * Defaults, each from the method this follows. Every one is overridable and echoed in the report.
 *
 * @type {Readonly<HotspotSettings>}
 */
export const DEFAULTS = Object.freeze({
  // Below this many commits in the window a file is not ranked: one commit is
  // a creation or a single fix, and ranking it would compare an anecdote with
  // a trend.
  minRevisions: 2,
  // code-maat's --max-changeset-size default. A commit touching more files
  // than this is a reformat, a rename sweep or a dependency bump: every pair
  // in it would read as coupled, and none of them is.
  maxChangeset: 30,
  // code-maat's defaults for coupling: --min-revs 5, --min-shared-revs 5,
  // --min-coupling 30. Fewer shared commits than this is coincidence.
  minCouplingRevisions: 5,
  minSharedRevisions: 5,
  minCouplingDegree: 30,
});

/** How the score is computed, in words, carried into every report. */
export const FORMULA = Object.freeze({
  score: 'churn × complexity × reach, each a ratio to the highest value among the items ranked',
  churn: 'revisions in the window / the most revisions of any ranked item',
  complexity: 'whitespace complexity at the revision / the highest of any ranked item',
  reach: '(1 + log2(1 + fan-in)) / (1 + log2(1 + the highest fan-in of any ranked item))',
  whitespaceComplexity: 'the sum, over non-blank lines, of 1 + the line\'s indentation in 4-column steps '
    + '(a tab is 4 columns): lines of code weighted by nesting. An indentation measure in the manner of '
    + 'Tornhill, not cyclomatic complexity.',
  fanIn: 'distinct files importing the file. In Go an import names a package, so each file of an imported '
    + 'package counts the importer (fanInUnit: package).',
  coupling: 'degree = shared commits / the mean of the two items\' revisions, as a whole percentage '
    + '(code-maat\'s definition), over commits touching at most maxChangeset files',
});

/**
 * Lines of code and whitespace complexity of one file's text.
 *
 * Whitespace complexity is Tornhill's language-neutral proxy: deeper
 * indentation means more nested logic, in every language that is indented. It
 * is a proxy and named as one -- the report never calls it cyclomatic.
 *
 * Each non-blank line counts 1 plus its depth. Indentation alone scored every
 * flat file zero, and a zero factor erased the churn of a file changed in
 * every commit -- the multiplication then said nothing about the one thing it
 * was asked about.
 *
 * @param {string} text
 * @returns {{loc: number, indentation: number, complexity: number}}
 */
export function measureText(text) {
  let loc = 0;
  let indentation = 0;
  for (const line of String(text).split(/\r?\n/)) {
    if (line.trim() === '') continue;
    loc += 1;
    let width = 0;
    for (const char of line) {
      if (char === ' ') width += 1;
      else if (char === String.fromCharCode(9)) width += 4;
      else break;
    }
    indentation += Math.floor(width / 4);
  }
  // Per line, so that two half-steps on two lines are not one whole step.
  return { loc, indentation, complexity: loc + indentation };
}

/**
 * Map every commit's paths onto the path the file has at the revision.
 *
 * git log walks newest first, so a rename `old -> new` is met after every
 * commit that touched `new`. From then on, `old` means the file that is now
 * called whatever `new` resolves to. A path that resolves to nothing in the
 * revision's tree belonged to a file that has since been deleted.
 *
 * @param {Array<{sha: string, date: string, files: Array<{path: string, from?: string, added: number, deleted: number, binary: boolean}>}>} commits newest first
 * @param {Iterable<string>} tree paths at the revision
 * @returns {{commits: Array<{sha: string, date: string, size: number, files: Array<{path: string, added: number, deleted: number, binary: boolean}>}>, renames: number, deleted: Set<string>}}
 */
export function resolveRenames(commits, tree) {
  const present = new Set(tree);
  /** @type {Map<string, string>} */
  const alias = new Map();
  const deleted = new Set();
  let renames = 0;
  const resolved = asArray(commits).map((commit) => {
    const files = [];
    // Size is every path the commit touched, whatever became of it: a sweep
    // over 80 files is a sweep even if 70 of them are gone today.
    const size = commit.files.length;
    for (const entry of commit.files) {
      const current = alias.get(entry.path) ?? entry.path;
      if (entry.from !== undefined) {
        renames += 1;
        alias.set(entry.from, current);
      }
      if (!present.has(current)) { deleted.add(current); continue; }
      files.push({ path: current, added: entry.added, deleted: entry.deleted, binary: entry.binary });
    }
    return { sha: commit.sha, date: commit.date, size, files };
  });
  return { commits: resolved, renames, deleted };
}

/**
 * The markers a file uses to say it was generated, in the order checked.
 *
 * A file's own first lines are its declaration of authorship, as
 * .gitattributes is the repository's: reading them is not guessing. Without
 * this, Mirofy's own generated validators led its hidden-coupling list,
 * regenerated alongside the catalogue they validate on every release.
 */
/** @type {ReadonlyArray<[string, RegExp]>} */
export const GENERATED_MARKERS = Object.freeze([
  // Go's convention, exactly: https://go.dev/s/generatedcode
  ['Code generated ... DO NOT EDIT.', /^\/\/ Code generated .* DO NOT EDIT\.$/],
  ['@generated', /^(?:\/\/|#|\/?\*+|--|;)\s*@generated\b/],
  ['Do not edit by hand', /^(?:\/\/|#|\/?\*+|--|;)\s*.*\bdo not edit by hand\b/i],
  ['DO NOT EDIT', /^(?:\/\/|#|\/?\*+|--|;)\s*(?:this file (?:is|was) )?(?:auto-?)?generated\b.*\bDO NOT EDIT\b/i],
]);

/**
 * The generated-file marker in the file's leading comment, or null.
 *
 * Only a comment line among the first five counts, each marker matched
 * against the whole line: a string literal or code that merely mentions
 * "@generated" or "DO NOT EDIT" is not a declaration. Blank lines, a shebang
 * and `package` / `"use strict"` style first statements are passed over;
 * anything else ends the header.
 *
 * @param {string|null|undefined} text
 * @returns {string|null}
 */
export function generatedHeader(text) {
  if (typeof text !== 'string') return null;
  const lines = text.split(/\r?\n/, 5);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#!')) continue;
    const comment = /^(?:\/\/|#|\/?\*+|--|;)/.test(line);
    if (!comment) {
      if (/^(?:package\s|['"]use strict['"])/.test(line)) continue;
      return null;
    }
    for (const [name, pattern] of GENERATED_MARKERS) if (pattern.test(line)) return name;
  }
  return null;
}

/**
 * How an adapter's imports name what they depend on, which decides what the
 * absence of an import can prove.
 *
 * - `file`: an import names a file (relative JS/TS, Python, C and C++
 *   includes). No import between two such files means neither names the other.
 * - `package`: an import names a package directory (Go). Files of one package
 *   use each other with no import at all, and an import of a package is
 *   recorded against one file of it, so fan-in is counted per package and given
 *   to each of its files.
 * - `implicit`: the language can use code with no import line (Java, Kotlin
 *   and C# in one package or namespace, or fully qualified; Rust crate paths;
 *   PHP and Ruby autoloading). Absence of an import proves nothing, so a pair
 *   involving such a file is never called hidden.
 */
export const LINKAGE = Object.freeze({
  imports: 'file', python: 'file', cpp: 'file',
  go: 'package',
  java: 'implicit', kotlin: 'implicit', csharp: 'implicit', rust: 'implicit', php: 'implicit', ruby: 'implicit',
});

const reachOf = (fanIn) => 1 + Math.log2(1 + fanIn);
const round = (value) => Math.round(value * 10000) / 10000;
// Code-unit order, never localeCompare: a ranking that depends on the
// machine's locale is not deterministic.
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Score and order items that already carry revisions, complexity and fanIn.
 *
 * Ties are broken by revisions, then lines changed, then name -- so two runs
 * over the same history always print the same list.
 */
function rank(items) {
  // A loop, not Math.max(...spread): spreading a hundred thousand files into
  // one call's arguments overflows the stack.
  let maxRevisions = 1;
  let maxComplexity = 1;
  let maxFanIn = 0;
  for (const item of items) {
    if (item.revisions > maxRevisions) maxRevisions = item.revisions;
    if (item.complexity > maxComplexity) maxComplexity = item.complexity;
    if (item.fanIn > maxFanIn) maxFanIn = item.fanIn;
  }
  const maxReach = reachOf(maxFanIn);
  for (const item of items) {
    const factors = {
      churn: item.revisions / maxRevisions,
      complexity: item.complexity / maxComplexity,
      reach: reachOf(item.fanIn) / maxReach,
    };
    item.exactScore = factors.churn * factors.complexity * factors.reach;
    item.score = round(item.exactScore);
    item.factors = { churn: round(factors.churn), complexity: round(factors.complexity), reach: round(factors.reach) };
  }
  items.sort((a, b) => b.exactScore - a.exactScore || b.revisions - a.revisions
    || (b.linesAdded + b.linesDeleted) - (a.linesAdded + a.linesDeleted) || byText(a.id, b.id));
  return items.map((item, index) => {
    const ranked = { rank: index + 1, ...item };
    delete ranked.exactScore;
    return ranked;
  });
}

const pairKey = (a, b) => (a < b ? `${a}${String.fromCharCode(0)}${b}` : `${b}${String.fromCharCode(0)}${a}`);

/**
 * Pairs that change together, by code-maat's definition of degree.
 *
 * @param {Array<Set<string>>} changesets the items each included commit touched
 * @param {Array<string>} shas sha per changeset, same order
 */
function couplingPairs(changesets, shas, options) {
  /** @type {Map<string, number>} */
  const revisions = new Map();
  // Only the newest five, and the oldest, are reported, so only those are
  // kept: every shared sha of every pair is tens of millions of references
  // on a long history.
  /** @type {Map<string, {shared: number, shas: string[], oldest: string}>} */
  const pairs = new Map();
  changesets.forEach((items, index) => {
    const sorted = [...items].sort(byText);
    for (const item of sorted) revisions.set(item, (revisions.get(item) ?? 0) + 1);
    for (let i = 0; i < sorted.length; i += 1) {
      for (let j = i + 1; j < sorted.length; j += 1) {
        const key = pairKey(sorted[i], sorted[j]);
        if (!pairs.has(key)) pairs.set(key, { shared: 0, shas: [], oldest: '' });
        const pair = pairs.get(key);
        pair.shared += 1;
        if (pair.shas.length < 5) pair.shas.push(shas[index]);
        pair.oldest = shas[index];
      }
    }
  });
  const out = [];
  for (const [key, pair] of pairs) {
    const [a, b] = key.split(String.fromCharCode(0));
    const revisionsA = revisions.get(a);
    const revisionsB = revisions.get(b);
    if (revisionsA < options.minCouplingRevisions || revisionsB < options.minCouplingRevisions) continue;
    if (pair.shared < options.minSharedRevisions) continue;
    const degree = Math.round((pair.shared * 200) / (revisionsA + revisionsB));
    if (degree < options.minCouplingDegree) continue;
    // shas are newest first, as git log gave them.
    out.push({ a, b, shared: pair.shared, revisionsA, revisionsB, degree,
      range: `${pair.oldest.slice(0, 12)}..${pair.shas[0].slice(0, 12)}`,
      commits: pair.shas });
  }
  out.sort((x, y) => y.degree - x.degree || y.shared - x.shared || byText(x.a, y.a) || byText(x.b, y.b));
  return out;
}

/**
 * Rank hotspots and find change coupling.
 *
 * @param {object} input
 * @param {{revision: string, revisionDate: string, shallow: boolean, since: {spec: string, cutoff: string|null},
 *          commits: Array<object>, merges: number, truncated: boolean, tree: string[], boundaryCommits?: string[]}} input.history
 * @param {string[]} input.analysed source files a language adapter read
 * @param {Map<string, string>|Record<string, string>} [input.generated] path -> attribute
 * @param {Record<string, string|null>|Map<string, string|null>} input.texts path -> text at the revision
 * @param {Array<{from: string, to: string}>} input.dependencies in-repository static edges, file to file
 * @param {Array<{path: string|null, reason: string}>} [input.scanGaps]
 * @param {Array<{path: string, specifier: string}>} [input.unresolved] imports naming something in the
 *   repository by a name the scan does not resolve to a file (a path alias, a workspace package)
 * @param {(path: string) => string|null} input.componentOf
 * @param {(path: string) => 'file'|'package'|'implicit'|null} [input.linkageOf] how the file's imports name
 *   their targets (see LINKAGE); defaults to `file`
 * @param {Array<{from: string, to: string}>} [input.componentDependencies]
 * @param {string} [input.scannedAt] which checkout the structure was read from; it always matches the revision
 * @param {Partial<HotspotSettings>} [input.options]
 */
export function analyseHotspots({
  history, analysed, generated = new Map(), texts, dependencies, scanGaps = [], unresolved = [], componentOf,
  linkageOf = () => 'file', componentDependencies = [], scannedAt = 'the revision', options = {},
}) {
  if (!history || !Array.isArray(history.commits)) throw new TypeError('hotspots: a history is required');
  if (typeof componentOf !== 'function') throw new TypeError('hotspots: componentOf(path) is required');
  const settings = { ...DEFAULTS, ...Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)) };
  const generatedMap = generated instanceof Map ? generated : new Map(Object.entries(generated));
  const textOf = (file) => (texts instanceof Map ? texts.get(file) : texts?.[file]);
  const gaps = [];

  const { commits, renames, deleted } = resolveRenames(history.commits, history.tree);
  const inTree = new Set(history.tree);
  const analysedSet = new Set(asArray(analysed).filter((file) => inTree.has(file)));

  // Scope: source an adapter read, present at the revision, and not declared
  // generated or vendored. Everything left out is counted, and named in JSON.
  const excludedGenerated = [];
  const scope = new Set();
  for (const file of [...analysedSet].sort(byText)) {
    if (generatedMap.has(file)) { excludedGenerated.push({ path: file, attribute: generatedMap.get(file) }); continue; }
    const header = generatedHeader(textOf(file));
    if (header) { excludedGenerated.push({ path: file, attribute: `header: ${header}` }); continue; }
    scope.add(file);
  }

  // Per-file history over the window.
  /** @type {Map<string, {revisions: number, linesAdded: number, linesDeleted: number, binary: boolean, shas: string[]}>} */
  const perFile = new Map();
  const notSourceChurned = new Set();
  for (const commit of commits) {
    for (const entry of commit.files) {
      if (!scope.has(entry.path)) {
        if (!analysedSet.has(entry.path)) notSourceChurned.add(entry.path);
        continue;
      }
      if (!perFile.has(entry.path)) perFile.set(entry.path, { revisions: 0, linesAdded: 0, linesDeleted: 0, binary: false, shas: [] });
      const record = perFile.get(entry.path);
      // A path listed twice in one commit (git does not, but a merge of
      // renames could) is still one revision.
      if (record.shas[record.shas.length - 1] !== commit.sha) {
        record.revisions += 1;
        record.shas.push(commit.sha);
      }
      record.linesAdded += entry.added;
      record.linesDeleted += entry.deleted;
      if (entry.binary) record.binary = true;
    }
  }

  // Structure: fan-in from the scan's edges, counted by distinct importer.
  // For a package-linked language an edge names the package, so it is
  // re-pointed at every file of the target's directory: each file of an
  // imported package counts the importer once. Recording it against the one
  // file the scanner cited gave that file all the fan-in and its siblings none.
  const SEP = String.fromCharCode(0);
  const dirOf = (file) => (file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '');
  const linkage = (file) => linkageOf(file) ?? 'file';
  /** @type {Map<string, string[]>} */
  const filesInDir = new Map();
  for (const file of analysedSet) {
    const dir = dirOf(file);
    if (!filesInDir.has(dir)) filesInDir.set(dir, []);
    filesInDir.get(dir).push(file);
  }
  /** @type {Map<string, Set<string>>} */
  const importers = new Map();
  const edgeSet = new Set();
  const dirEdgeSet = new Set();
  for (const edge of asArray(dependencies)) {
    if (!edge?.from || !edge?.to || edge.from === edge.to) continue;
    dirEdgeSet.add(`${dirOf(edge.from)}${SEP}${dirOf(edge.to)}`);
    const packageEdge = linkage(edge.to) === 'package';
    if (!packageEdge) edgeSet.add(`${edge.from}${SEP}${edge.to}`);
    // A Go test file (_test.go) is compiled only into its own package's
    // tests; an importer of the package cannot reach it, so it gets no fan-in.
    const targets = packageEdge
      ? (filesInDir.get(dirOf(edge.to)) ?? [edge.to])
        .filter((file) => linkage(file) === 'package' && !file.endsWith('_test.go'))
      : [edge.to];
    for (const target of targets) {
      if (target === edge.from) continue;
      if (!importers.has(target)) importers.set(target, new Set());
      importers.get(target).add(edge.from);
    }
  }
  const linked = (a, b) => edgeSet.has(`${a}${SEP}${b}`) || edgeSet.has(`${b}${SEP}${a}`);
  const dirLinked = (a, b) => dirEdgeSet.has(`${dirOf(a)}${SEP}${dirOf(b)}`) || dirEdgeSet.has(`${dirOf(b)}${SEP}${dirOf(a)}`);
  const unresolvedPaths = new Set(asArray(unresolved).map((entry) => entry?.path).filter(Boolean));
  const gapPaths = new Set([...asArray(scanGaps).map((gap) => gap?.path).filter(Boolean), ...unresolvedPaths]);

  const measured = new Map();
  const unreadable = [];
  for (const file of scope) {
    const text = textOf(file);
    if (typeof text !== 'string') { unreadable.push(file); continue; }
    measured.set(file, measureText(text));
  }

  const belowMinimum = [];
  let unchanged = 0;
  const fileItems = [];
  for (const file of [...scope].sort(byText)) {
    const record = perFile.get(file);
    if (!record) { unchanged += 1; continue; }
    if (!measured.has(file)) continue;
    if (record.revisions < settings.minRevisions) { belowMinimum.push(file); continue; }
    const size = measured.get(file);
    fileItems.push({
      id: file,
      path: file,
      component: componentOf(file),
      revisions: record.revisions,
      linesAdded: record.linesAdded,
      linesDeleted: record.linesDeleted,
      loc: size.loc,
      complexity: size.complexity,
      fanIn: importers.get(file)?.size ?? 0,
      fanInUnit: linkage(file) === 'package' ? 'package' : 'file',
      firstCommit: record.shas[record.shas.length - 1],
      lastCommit: record.shas[0],
      range: `${record.shas[record.shas.length - 1].slice(0, 12)}..${record.shas[0].slice(0, 12)}`,
      citation: `${file}@${history.revision}`,
    });
  }
  // A file's id is its path, which it already carries.
  const files = rank(fileItems).map((item) => {
    const entry = { ...item };
    delete entry.id;
    return entry;
  });

  // Components: the same three factors, over each component's in-scope files.
  /** @type {Map<string, {files: Set<string>, shas: Set<string>, newest: string|null, oldest: string|null, linesAdded: number, linesDeleted: number}>} */
  const perComponent = new Map();
  for (const commit of commits) {
    for (const entry of commit.files) {
      if (!scope.has(entry.path)) continue;
      const owner = componentOf(entry.path);
      if (!owner) continue;
      if (!perComponent.has(owner)) perComponent.set(owner, { files: new Set(), shas: new Set(), newest: null, oldest: null, linesAdded: 0, linesDeleted: 0 });
      const record = perComponent.get(owner);
      record.files.add(entry.path);
      if (!record.shas.has(commit.sha)) {
        record.shas.add(commit.sha);
        if (!record.newest) record.newest = commit.sha;
        record.oldest = commit.sha;
      }
      record.linesAdded += entry.added;
      record.linesDeleted += entry.deleted;
    }
  }
  /** @type {Map<string, Set<string>>} */
  const componentImporters = new Map();
  const componentEdgeSet = new Set();
  for (const edge of asArray(componentDependencies)) {
    if (!edge?.from || !edge?.to || edge.from === edge.to) continue;
    if (!componentImporters.has(edge.to)) componentImporters.set(edge.to, new Set());
    componentImporters.get(edge.to).add(edge.from);
    componentEdgeSet.add(`${edge.from}${String.fromCharCode(0)}${edge.to}`);
  }
  const componentLinked = (a, b) => componentEdgeSet.has(`${a}${String.fromCharCode(0)}${b}`)
    || componentEdgeSet.has(`${b}${String.fromCharCode(0)}${a}`);
  const componentComplexity = new Map();
  const componentGaps = new Set();
  const componentImplicit = new Set();
  for (const file of scope) {
    const owner = componentOf(file);
    if (!owner) continue;
    componentComplexity.set(owner, (componentComplexity.get(owner) ?? 0) + (measured.get(file)?.complexity ?? 0));
    if (gapPaths.has(file)) componentGaps.add(owner);
    if (linkage(file) === 'implicit') componentImplicit.add(owner);
  }
  const componentItems = [];
  for (const [id, record] of [...perComponent.entries()].sort(([x], [y]) => byText(x, y))) {
    if (record.shas.size < settings.minRevisions) continue;
    componentItems.push({
      id,
      revisions: record.shas.size,
      linesAdded: record.linesAdded,
      linesDeleted: record.linesDeleted,
      complexity: componentComplexity.get(id) ?? 0,
      fanIn: componentImporters.get(id)?.size ?? 0,
      filesChanged: record.files.size,
      firstCommit: record.oldest,
      lastCommit: record.newest,
      range: `${String(record.oldest).slice(0, 12)}..${String(record.newest).slice(0, 12)}`,
    });
  }
  const components = rank(componentItems);

  // Change coupling, over commits small enough to mean something.
  const large = commits.filter((commit) => commit.size > settings.maxChangeset);
  const included = commits.filter((commit) => commit.size <= settings.maxChangeset);
  const fileChangesets = included.map((commit) => new Set(commit.files.map((entry) => entry.path).filter((file) => scope.has(file))));
  const componentChangesets = included.map((commit) => new Set(commit.files
    .filter((entry) => scope.has(entry.path)).map((entry) => componentOf(entry.path)).filter(Boolean)));
  const shas = included.map((commit) => commit.sha);

  const fileCoupling = couplingPairs(fileChangesets, shas, settings).map((pair) => {
    const componentA = componentOf(pair.a);
    const componentB = componentOf(pair.b);
    const crossesComponents = componentA !== componentB;
    // In order, the first that holds:
    //   file          a recorded import of one file by the other.
    //   same-package  both in one directory of a package- or namespace-scoped
    //                 language, where code is shared with no import at all.
    //   package       an import between their directories (a Go package
    //                 import, or any import between the two directories).
    //   component     none of those, but their components are linked.
    //   unknown       one of the two has an import the scan could not resolve,
    //                 or is in a language that can use code with no import --
    //                 the missing edge could be there, so "hidden" would be a guess.
    //   none          both files are in languages whose imports name files or
    //                 packages, both were read fully, and no dependency was
    //                 found either way: HIDDEN coupling.
    const kindA = linkage(pair.a);
    const kindB = linkage(pair.b);
    const scoped = kindA !== 'file' || kindB !== 'file';
    let staticLink = 'none';
    if (linked(pair.a, pair.b)) staticLink = 'file';
    else if (scoped && kindA !== 'file' && kindB !== 'file' && dirOf(pair.a) === dirOf(pair.b)) staticLink = 'same-package';
    else if (scoped && dirLinked(pair.a, pair.b)) staticLink = 'package';
    else if (crossesComponents && componentA && componentB && componentLinked(componentA, componentB)) staticLink = 'component';
    else if (gapPaths.has(pair.a) || gapPaths.has(pair.b) || kindA === 'implicit' || kindB === 'implicit') staticLink = 'unknown';
    return { ...pair, componentA, componentB, crossesComponents, staticLink, hidden: staticLink === 'none' };
  });
  const componentCoupling = couplingPairs(componentChangesets, shas, settings).map((pair) => {
    let staticLink = 'none';
    if (componentLinked(pair.a, pair.b)) staticLink = 'component';
    else if (componentGaps.has(pair.a) || componentGaps.has(pair.b)
      || componentImplicit.has(pair.a) || componentImplicit.has(pair.b)) staticLink = 'unknown';
    return { ...pair, staticLink, hidden: staticLink === 'none' };
  });

  // What this could not establish, each with its reason.
  if (history.shallow) {
    const boundary = asArray(history.boundaryCommits);
    gaps.push({ kind: 'shallow-history', count: boundary.length, commits: boundary,
      reason: 'This is a shallow clone: commits before its boundary are not in the repository. '
        + `${boundary.length} boundary commit(s) in the window are left out, because git reports a boundary commit `
        + 'as adding every file it holds. Every count here is therefore a lower bound. Fetch full history '
        + '(git fetch --unshallow) for a complete window.' });
  }
  if (history.truncated) {
    gaps.push({ kind: 'window-truncated', reason: `The window was cut at --max-commits ${commits.length}; `
      + 'older commits inside --since were not read.' });
  }
  if (history.merges > 0) {
    gaps.push({ kind: 'merge-commits-excluded', count: history.merges, reason: `${history.merges} merge commit(s) `
      + 'in the window are not counted: a merge repeats changes already counted on the branch that made them.' });
  }
  if (large.length) {
    gaps.push({ kind: 'large-commits-excluded-from-coupling', count: large.length,
      commits: large.map((commit) => commit.sha), reason: `${large.length} commit(s) touched more than `
        + `${settings.maxChangeset} files and are left out of change coupling (they still count as revisions): `
        + 'every pair in a sweep would read as coupled.' });
  }
  if (belowMinimum.length) {
    gaps.push({ kind: 'too-few-revisions', count: belowMinimum.length, paths: belowMinimum,
      reason: `${belowMinimum.length} changed source file(s) have fewer than ${settings.minRevisions} commits in the `
        + 'window, too few to rank.' });
  }
  if (excludedGenerated.length) {
    gaps.push({ kind: 'generated-or-vendored', count: excludedGenerated.length, paths: excludedGenerated.map((entry) => entry.path),
      attributes: excludedGenerated.map((entry) => entry.attribute),
      reason: `${excludedGenerated.length} file(s) are marked linguist-generated or linguist-vendored in .gitattributes, `
        + 'or say in their first lines that they are generated, and are not ranked.' });
  }
  if (unreadable.length) {
    gaps.push({ kind: 'unreadable-at-revision', count: unreadable.length, paths: unreadable,
      reason: `${unreadable.length} file(s) could not be read at the revision, so their size is unknown and they are not ranked.` });
  }
  if (notSourceChurned.size) {
    const paths = [...notSourceChurned].filter((file) => !deleted.has(file)).sort(byText);
    if (paths.length) {
      gaps.push({ kind: 'not-source', count: paths.length, paths,
        reason: `${paths.length} changed file(s) are not source any adapter reads (documentation, data, `
          + 'configuration), so they have no fan-in and are not ranked.' });
    }
  }
  if (unresolvedPaths.size) {
    const specifiers = [...new Set(asArray(unresolved).map((entry) => entry.specifier))].sort(byText);
    gaps.push({ kind: 'unresolved-in-repository-imports', count: unresolvedPaths.size, paths: [...unresolvedPaths].sort(byText),
      specifiers, reason: `${unresolvedPaths.size} file(s) import code in this repository by a name the scan does not `
        + `resolve to a file (${specifiers.slice(0, 3).join(', ')}${specifiers.length > 3 ? ', ...' : ''}): a path alias or a `
        + 'workspace package. Their targets get no fan-in from them, and coupling involving them is "unknown".' });
  }
  if (gapPaths.size) {
    gaps.push({ kind: 'fan-in-lower-bound', count: gapPaths.size, paths: [...gapPaths].sort(byText),
      reason: `${gapPaths.size} file(s) have imports the scan could not resolve. Any of them could import a ranked `
        + 'file, so fan-in is a lower bound, and coupling involving them is "unknown" rather than hidden.' });
  }
  const implicitFiles = [...scope].filter((file) => linkage(file) === 'implicit');
  if (implicitFiles.length) {
    gaps.push({ kind: 'implicit-dependencies', count: implicitFiles.length,
      reason: `${implicitFiles.length} source file(s) are in languages that can use code with no import (Java, Kotlin, `
        + 'C#, Rust, PHP, Ruby). Their fan-in counts recorded imports only, and coupling involving them is never '
        + 'called hidden.' });
  }

  const oldest = commits.length ? commits[commits.length - 1] : null;
  const newest = commits.length ? commits[0] : null;
  return {
    schemaVersion: 1,
    measures: 'hotspots (churn × complexity × reach) and change coupling, from git history',
    revision: history.revision,
    scannedAt,
    window: {
      since: history.since.spec,
      cutoff: history.since.cutoff,
      anchoredTo: history.revisionDate,
      commits: commits.length,
      oldest: oldest ? { sha: oldest.sha, date: oldest.date } : null,
      newest: newest ? { sha: newest.sha, date: newest.date } : null,
      range: oldest ? `${oldest.sha.slice(0, 12)}..${newest.sha.slice(0, 12)}` : null,
      renamesFollowed: renames,
    },
    formula: FORMULA,
    thresholds: {
      minRevisions: settings.minRevisions,
      maxChangeset: settings.maxChangeset,
      minCouplingRevisions: settings.minCouplingRevisions,
      minSharedRevisions: settings.minSharedRevisions,
      minCouplingDegree: settings.minCouplingDegree,
    },
    scope: { sourceFiles: scope.size, ranked: files.length, unchangedInWindow: unchanged },
    files,
    components,
    coupling: { files: fileCoupling, components: componentCoupling },
    gaps,
    claim: 'A hotspot is where change and complexity meet; it is a place to look first, not a defect. Coupling '
      + 'says two items changed in the same commits, not why. "Hidden" means the scan read both files in a language '
      + 'whose imports name their targets and found no direct dependency either way (an indirect one, through a third '
      + 'file, is not ruled out); "unknown" means it could not rule a direct one out.',
  };
}
