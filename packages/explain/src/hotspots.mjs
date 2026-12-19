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
  const maxRevisions = Math.max(1, ...items.map((item) => item.revisions));
  const maxComplexity = Math.max(1, ...items.map((item) => item.complexity));
  const maxReach = reachOf(Math.max(0, ...items.map((item) => item.fanIn)));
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
  /** @type {Map<string, {shared: number, shas: string[]}>} */
  const pairs = new Map();
  changesets.forEach((items, index) => {
    const sorted = [...items].sort(byText);
    for (const item of sorted) revisions.set(item, (revisions.get(item) ?? 0) + 1);
    for (let i = 0; i < sorted.length; i += 1) {
      for (let j = i + 1; j < sorted.length; j += 1) {
        const key = pairKey(sorted[i], sorted[j]);
        if (!pairs.has(key)) pairs.set(key, { shared: 0, shas: [] });
        const pair = pairs.get(key);
        pair.shared += 1;
        pair.shas.push(shas[index]);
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
      range: `${pair.shas[pair.shas.length - 1].slice(0, 12)}..${pair.shas[0].slice(0, 12)}`,
      commits: pair.shas.slice(0, 5) });
  }
  out.sort((x, y) => y.degree - x.degree || y.shared - x.shared || byText(x.a, y.a) || byText(x.b, y.b));
  return out;
}

/**
 * Rank hotspots and find change coupling.
 *
 * @param {object} input
 * @param {{revision: string, revisionDate: string, shallow: boolean, since: {spec: string, cutoff: string|null},
 *          commits: Array<object>, merges: number, truncated: boolean, tree: string[]}} input.history
 * @param {string[]} input.analysed source files a language adapter read
 * @param {Map<string, string>|Record<string, string>} [input.generated] path -> attribute
 * @param {Record<string, string|null>|Map<string, string|null>} input.texts path -> text at the revision
 * @param {Array<{from: string, to: string}>} input.dependencies file-level in-repository static edges
 * @param {Array<{path: string|null, reason: string}>} [input.scanGaps]
 * @param {(path: string) => string|null} input.componentOf
 * @param {Array<{from: string, to: string}>} [input.componentDependencies]
 * @param {string[]} [input.modified] tracked files whose working tree differs from the revision
 * @param {Partial<HotspotSettings>} [input.options]
 */
export function analyseHotspots({
  history, analysed, generated = new Map(), texts, dependencies, scanGaps = [], componentOf,
  componentDependencies = [], modified = [], options = {},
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

  // Structure: fan-in from the scan's file-level edges, counted by distinct importer.
  /** @type {Map<string, Set<string>>} */
  const importers = new Map();
  const edgeSet = new Set();
  for (const edge of asArray(dependencies)) {
    if (!edge?.from || !edge?.to || edge.from === edge.to) continue;
    if (!importers.has(edge.to)) importers.set(edge.to, new Set());
    importers.get(edge.to).add(edge.from);
    edgeSet.add(`${edge.from}${String.fromCharCode(0)}${edge.to}`);
  }
  const linked = (a, b) => edgeSet.has(`${a}${String.fromCharCode(0)}${b}`) || edgeSet.has(`${b}${String.fromCharCode(0)}${a}`);
  const gapPaths = new Set(asArray(scanGaps).map((gap) => gap?.path).filter(Boolean));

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
  for (const file of scope) {
    const owner = componentOf(file);
    if (!owner) continue;
    componentComplexity.set(owner, (componentComplexity.get(owner) ?? 0) + (measured.get(file)?.complexity ?? 0));
    if (gapPaths.has(file)) componentGaps.add(owner);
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
    // file: a recorded import between the two. component: none between the
    // files, but one between their components. unknown: neither, and one of
    // the two has an import the scanner could not resolve -- which could be
    // the missing edge, so "hidden" would be a guess. none: the scan read
    // both files fully and found no dependency either way.
    let staticLink = 'none';
    if (linked(pair.a, pair.b)) staticLink = 'file';
    else if (crossesComponents && componentA && componentB && componentLinked(componentA, componentB)) staticLink = 'component';
    else if (gapPaths.has(pair.a) || gapPaths.has(pair.b)) staticLink = 'unknown';
    return { ...pair, componentA, componentB, crossesComponents, staticLink, hidden: staticLink === 'none' };
  });
  const componentCoupling = couplingPairs(componentChangesets, shas, settings).map((pair) => {
    let staticLink = 'none';
    if (componentLinked(pair.a, pair.b)) staticLink = 'component';
    else if (componentGaps.has(pair.a) || componentGaps.has(pair.b)) staticLink = 'unknown';
    return { ...pair, staticLink, hidden: staticLink === 'none' };
  });

  // What this could not establish, each with its reason.
  if (history.shallow) {
    gaps.push({ kind: 'shallow-history', reason: 'This is a shallow clone: commits before its boundary are '
      + 'not in the repository, so every count here is a lower bound. Fetch full history (git fetch --unshallow) '
      + 'for a complete window.' });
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
      reason: `${excludedGenerated.length} file(s) are marked linguist-generated or linguist-vendored in .gitattributes `
        + 'and are not ranked.' });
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
  if (gapPaths.size) {
    gaps.push({ kind: 'fan-in-lower-bound', count: gapPaths.size, paths: [...gapPaths].sort(byText),
      reason: `${gapPaths.size} file(s) have imports the scanner could not resolve. Any of them could import a ranked `
        + 'file, so fan-in is a lower bound, and coupling involving them is "unknown" rather than hidden.' });
  }
  const dirty = asArray(modified).filter((file) => scope.has(file)).sort(byText);
  if (dirty.length) {
    gaps.push({ kind: 'working-tree-differs', count: dirty.length, paths: dirty,
      reason: `${dirty.length} ranked file(s) differ in the working tree from the revision. Fan-in was read from `
        + 'the working tree; history and size from the revision.' });
  }

  const oldest = commits.length ? commits[commits.length - 1] : null;
  const newest = commits.length ? commits[0] : null;
  return {
    schemaVersion: 1,
    measures: 'hotspots (churn × complexity × reach) and change coupling, from git history',
    revision: history.revision,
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
      + 'says two items changed in the same commits, not why. "Hidden" means the scan recorded no dependency '
      + 'between them; "unknown" means it could not rule one out.',
  };
}
