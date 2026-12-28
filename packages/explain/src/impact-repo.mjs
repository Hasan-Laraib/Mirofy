// `impact` against a real repository: choose the change set, scan the code on
// both sides of it, and hand both to the pure analysis in impact.mjs.
//
// Shared by the CLI and the MCP server, so an agent and a person asking about
// the same change get the same closure.
//
// Every side is scanned as the state it names, never as whatever happens to be
// on disk: a revision is scanned in place only if the checkout matches it, and
// otherwise as a temporary clean checkout (the rule `hotspots` settled on, and
// the helpers it uses); the index is scanned as a temporary copy of the index;
// only `--working-tree` reads the working tree, because that is the question.

import fs from 'node:fs';
import path from 'node:path';
import { ADAPTERS, scanRepository, CONFIG_ADAPTERS, rulesAskForAutorun } from '../../scanner/src/scan-repository.mjs';
import { AUTORUN_ADAPTER_ID } from '../../scanner/src/adapters/autorun.mjs';
import { componentIndex, deriveFromGraph, ownerOf } from '../../model/src/derive.mjs';
import {
  ChangeSetError, defaultBranchRef, diffChanges, filesOfState, mergeBase, repositoryTop, resolveCommit,
  withIndexCheckout, withRevisionCheckout, workingTreeChanges,
} from './git-history.mjs';
import { LINKAGE } from './hotspots.mjs';
import { classifyDependencies, declaredDependencies, ownOutputPaths } from './hotspots-repo.mjs';
import { analyseImpact } from './impact.mjs';
import { ruleIds } from './assert.mjs';

export { ChangeSetError };

const RULE_FILE = 'architecture-rules.json';
const BASELINE_FILE = 'architecture-baseline.json';

/**
 * The known-violation baseline beside a rule file, read while the checkout
 * exists, or null when there is none. `path` is as the rule file's is named:
 * relative to the scanned state, '/' separated. A file that is not JSON is
 * kept as `{path, document: null, error}` rather than thrown here: `impact`
 * never reads a baseline and must not fail on one, and the receipt, which
 * applies it, refuses it by name.
 *
 * @param {string} rulesFull the rule file's absolute path
 * @param {string} rulesShown the rule file as printed (rulesShownAs)
 * @returns {{path: string, document: object|null, error?: string}|null}
 */
function readBaselineBeside(rulesFull, rulesShown) {
  const full = path.join(path.dirname(rulesFull), BASELINE_FILE);
  if (!fs.existsSync(full)) return null;
  const at = baselineBeside(rulesShown);
  try {
    return { path: at, document: JSON.parse(fs.readFileSync(full, 'utf8')) };
  } catch (error) {
    return { path: at, document: null, error: String(/** @type {any} */ (error).message ?? error) };
  }
}

/** The baseline's name beside a rule file named so. */
export const baselineBeside = (rulesShown) => (rulesShown.includes('/')
  ? `${rulesShown.slice(0, rulesShown.lastIndexOf('/') + 1)}${BASELINE_FILE}` : BASELINE_FILE);

/**
 * The rule file as every output names it: relative to the directory given,
 * '/' separated, when it lies inside it (an absolute --rules into the
 * repository would otherwise put the user's own directory into a pull-request
 * body), and as given when it lies outside.
 *
 * @param {string} dir
 * @param {string|undefined} rulesPath
 */
export function rulesShownAs(dir, rulesPath) {
  return rulesLocation(dir, rulesPath).shown;
}

/**
 * Where a file named on the command line lies: inside the repository (then
 * `shown` is its path from `dir`, '/'-separated, `../` where it lies above
 * `dir`, and `fromTop` its path from the repository's top), or outside it
 * (then `shown` is the name as given and `outside` its absolute path). Each
 * side of a change reads a file inside the repository from its own checkout.
 *
 * @param {string} dir
 * @param {string|undefined} given
 * @returns {{shown: string, fromTop: string|null, outside: string|null}}
 */
export function rulesLocation(dir, given) {
  if (!given) return { shown: RULE_FILE, fromTop: null, outside: null };
  const text = String(given);
  const full = path.resolve(dir, text);
  const canonical = (target) => {
    try { return fs.realpathSync.native(target); } catch { /* not there: resolve its directory */ }
    try { return path.join(fs.realpathSync.native(path.dirname(target)), path.basename(target)); } catch { return target; }
  };
  const top = repositoryTop(dir);
  const file = canonical(full);
  const fromTop = top === null ? null : path.relative(top, file);
  const within = (relative) => relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  if (fromTop === null || !within(fromTop)) return { shown: text.split('\\').join('/'), fromTop: null, outside: full };
  return { shown: path.relative(canonical(path.resolve(dir)), file).split(path.sep).join('/'),
    fromTop: fromTop.split(path.sep).join('/'), outside: null };
}

/**
 * A Go file's package clause, and its line, or null when none can be read.
 * Comments are blanked first (newlines kept, so lines survive): a clause
 * mentioned in a doc comment is not the file's package.
 *
 * @param {string} text
 * @returns {{name: string, line: number}|null}
 */
export function goPackageClause(text) {
  const code = String(text).replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '');
  const lines = code.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^\s*package\s+([A-Za-z_][A-Za-z0-9_]*)\s*;?\s*$/.exec(lines[index]);
    if (match) return { name: match[1], line: index + 1 };
    if (lines[index].trim()) return null;
  }
  return null;
}

/** The rule file a side reads: inside the checkout, however it was named, or the one file outside it. */
const rulesFileOf = (root, { rulesPath, rulesShown = rulesPath ?? RULE_FILE, rulesOutside = null }) => (!rulesPath
  ? path.join(root, RULE_FILE) : rulesOutside ?? path.resolve(root, rulesShown));

/**
 * Read one scanned state into the shape analyseImpact takes. Runs while the
 * checkout exists: manifests and the rule file are read from it.
 */
function sideFrom({ graph, inventories, autorun }, { root, state, files, rulesPath, rulesShown = rulesPath ?? RULE_FILE, rulesOutside = null, withRules }) {
  const facts = graph.facts({});
  const inTree = new Set(files);
  const analysed = new Set();
  /** @type {Map<string, 'file'|'package'|'implicit'>} */
  const linkage = new Map();
  for (const adapter of ADAPTERS) {
    if (CONFIG_ADAPTERS.has(adapter.id)) continue;
    for (const file of inventories[adapter.id] ?? []) {
      if (!inTree.has(file)) continue;
      analysed.add(file);
      if (LINKAGE[adapter.id] && !linkage.has(file)) linkage.set(file, LINKAGE[adapter.id]);
    }
  }
  const manifestTexts = files.filter((file) => file === 'package.json' || file.endsWith('/package.json'))
    .map((file) => { try { return fs.readFileSync(path.join(root, file), 'utf8'); } catch { return null; } });
  const workspaceNames = new Set(facts.filter((fact) => fact.predicate === 'contains-package').map((fact) => String(fact.object)));
  const { dependencies, unresolved } = classifyDependencies(facts, { inTree, declared: declaredDependencies(manifestTexts), workspaceNames });
  const { packages } = componentIndex(facts);
  const derived = deriveFromGraph(graph);
  // Read now, while the checkout exists: Go files of one package are reached
  // through their package clause, and the walk runs after cleanup.
  /** @type {Map<string, {name: string, line: number}|null>} */
  const clauses = new Map();
  for (const file of analysed) {
    if (linkage.get(file) !== 'package') continue;
    let text = null;
    try { text = fs.readFileSync(path.join(root, file), 'utf8'); } catch { text = null; }
    clauses.set(file, text === null ? null : goPackageClause(text));
  }

  /** @type {{rules: any, acknowledgedGaps: any, path: string, baseline?: {path: string, document: object|null, error?: string}|null}|null} */
  let ruleFile = null;
  // A rule file inside the repository is read on each side from that side's
  // own copy, however it was named (an absolute --rules into the checkout
  // would otherwise read the working tree's file on both sides, and the change
  // could remove it unseen). Outside, it is the one file, as given.
  const rulesFull = rulesFileOf(root, { rulesPath, rulesShown, rulesOutside });
  // Only the head's rules judge the change, so only the head's file is read:
  // a malformed rule file at the base must not abort an answer that never uses it.
  if (withRules && fs.existsSync(rulesFull)) {
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(rulesFull, 'utf8'));
    } catch (error) {
      throw new ChangeSetError(`could not read the rule file ${rulesShown}: ${/** @type {any} */ (error).message}`);
    }
    // `null`, a number or a string parses, and has no rules to read.
    if (parsed === null || typeof parsed !== 'object') {
      throw new ChangeSetError(`the rule file ${rulesShown} is not a JSON object or array: it holds ${JSON.stringify(parsed)}`);
    }
    ruleFile = { rules: parsed.rules ?? parsed, acknowledgedGaps: parsed.acknowledgedGaps ?? [], path: rulesShown };
    // The ids assert, baselines and SARIF use; a file that gives two rules
    // one id is refused here as it is there.
    if (!Array.isArray(ruleFile.rules)) throw new ChangeSetError(`the rule file ${ruleFile.path} has no "rules" array`);
    try { ruleIds(ruleFile.rules); } catch (error) { throw new ChangeSetError(String(/** @type {any} */ (error).message ?? error)); }
    // Read now, while the checkout exists; only the receipt applies it.
    ruleFile.baseline = readBaselineBeside(rulesFull, rulesShown);
  }

  const gaps = graph.gaps().map((gap) => ({ path: gap.path ?? null, reason: gap.reason, adapter: gap.adapter }));
  const isAutorun = (gap) => gap.adapter === AUTORUN_ADAPTER_ID;
  return {
    side: {
      state,
      files,
      analysed: [...analysed],
      // Every file any reader opened, the config readers' too, before the
      // change set is applied: the files a command must never write over.
      inventoried: [...new Set(Object.values(inventories).flat())].sort(),
      dependencies,
      unresolved,
      // The autorun reader's gaps stay with what it read: they hide no import,
      // and every reader of scanGaps would otherwise call itself unproven over
      // a workflow anchor.
      scanGaps: gaps.filter((gap) => !isAutorun(gap)),
      // What the autorun reader read, for no-new-autorun; null when it did not run.
      autorun: autorun
        ? { inventory: [...(inventories[AUTORUN_ADAPTER_ID] ?? [])], entries: autorun.entries, gaps: gaps.filter(isAutorun) }
        : null,
      linkageOf: (file) => linkage.get(file) ?? null,
      componentOf: (file) => ownerOf(file, packages)?.name ?? null,
      goPackageClause: (file) => clauses.get(file) ?? null,
      model: { components: derived.components, relationships: derived.relationships },
      // Every fact of this scan, for claims checked against this state.
      facts,
      manifests: new Map(packages.map((entry) => [entry.name, entry.manifest])),
    },
    ruleFile,
  };
}

/**
 * Scan a checkout and read it into an impact side: the one scan path every caller shares.
 * `autorun`: `'rules'` reads what runs automatically when this side's rule file
 * holds a no-new-autorun rule; a boolean decides outright (the base follows the head).
 *
 * @param {string} root
 * @param {{kind: string, revision: string, label: string}} state
 * @param {string[]} files
 * @param {{rulesPath?: string, rulesShown?: string, rulesOutside?: string|null, withRules: boolean, autorun?: 'rules'|boolean}} options
 */
async function scanSide(root, state, files, { rulesPath, rulesShown, rulesOutside, withRules, autorun = 'rules' }) {
  const asked = autorun === 'rules'
    ? rulesAskForAutorun(rulesFileOf(root, { rulesPath, rulesShown, rulesOutside }))
    : Boolean(autorun);
  const scanned = await scanRepository({ repoRoot: root, revision: state.revision, autorun: asked });
  return sideFrom(scanned, { root, state, files, rulesPath, rulesShown, rulesOutside, withRules });
}

/**
 * Read one revision into an impact side: a scan of a clean temporary checkout
 * of it, whatever the working tree holds, with the revision's own rule file.
 *
 * @param {string} dir the repository, or a directory inside it
 * @param {string} revision any ref or sha
 * @param {{rulesPath?: string, warnings?: string[]}} [settings]
 */
export async function readRevisionSide(dir, revision, { rulesPath, warnings = [] } = {}) {
  const sha = resolveCommit(dir, revision);
  const state = { kind: /** @type {'revision'} */ ('revision'), revision: sha, label: sha };
  const files = filesOfState(dir, { revision: sha });
  return withRevisionCheckout(dir, sha, async (root) => {
    const where = rulesLocation(dir, rulesPath);
    return { ...await scanSide(root, state, files, { rulesPath, rulesShown: where.shown, rulesOutside: where.outside, withRules: true }),
      scannedAt: 'a temporary checkout of the revision' };
  }, warnings);
}

/**
 * Read the working tree, in place, into an impact side: what `mirofy verify`
 * checks a diagram against. Nothing is checked out; the directory is scanned
 * as it stands.
 *
 * The side is labelled with the HEAD commit when the working tree differs
 * from it only in the files this command reads or writes (`ownOutputs`,
 * relative to `dir` or absolute: a diagram, a mapping file, a report, a
 * badge), and `working-tree` otherwise, so a citation never names a commit
 * that does not hold the line it cites. Those files are never part of the
 * scanned list. The exemption is only sound for files that are not code: the
 * caller must refuse to write over a file the scan reads (verify-repo does).
 *
 * @param {string} dir the repository, or a directory inside it
 * @param {{rulesPath?: string, ownOutputs?: string[]}} [settings]
 * @returns {Promise<{side: any, ruleFile: any, commit: string, scannedAt: 'the working tree'}>}
 */
export async function readWorkingSide(dir, { rulesPath, ownOutputs = [] } = {}) {
  const commit = resolveCommit(dir, 'HEAD');
  const own = ownOutputPaths(dir, ownOutputs);
  const files = filesOfState(dir, { worktree: true }).filter((file) => !own.has(file));
  const { changed, deleted } = workingTreeChanges(dir);
  const clean = [...changed, ...deleted].every((file) => own.has(file));
  const state = clean
    ? { kind: /** @type {'revision'|'working-tree'} */ ('revision'), revision: commit, label: commit }
    : { kind: /** @type {'revision'|'working-tree'} */ ('working-tree'), revision: commit, label: 'working-tree' };
  const where = rulesLocation(dir, rulesPath);
  const read = await scanSide(dir, state, files, { rulesPath, rulesShown: where.shown, rulesOutside: where.outside, withRules: true });
  return { ...read, commit, scannedAt: /** @type {'the working tree'} */ ('the working tree') };
}

/**
 * The impact of a change in a real repository.
 *
 * @param {string} dir the repository, or a directory inside it
 * @param {object} [settings]
 * @param {string} [settings.base] the ref the change is measured from; its merge-base with the head is used
 * @param {string} [settings.head] the ref the change ends at (default HEAD)
 * @param {string[]} [settings.files] an explicit change set, relative to `dir`, read at the head
 * @param {boolean} [settings.staged] the index against HEAD
 * @param {boolean} [settings.workingTree] the working tree against HEAD
 * @param {boolean} [settings.scanBase] also scan the base (default true): needed for deleted files and rule outcomes before
 * @param {number|null} [settings.depth]
 * @param {number} [settings.maxFiles]
 * @param {string[]} [settings.testPatterns]
 * @param {string} [settings.rulesPath] relative to the scanned state (so a revision's own rule file is read), or absolute
 * @param {string[]} [settings.ownOutputs] files this command writes; never part of the change and never a reason for a clean checkout
 */
export async function impactForRepository(dir, {
  base, head, files, staged = false, workingTree = false, scanBase = true, depth = null, maxFiles,
  testPatterns, rulesPath, ownOutputs = [],
} = {}) {
  if (staged && workingTree) throw new ChangeSetError('--staged and --working-tree ask different questions; pick one');
  if (base && (files || staged || workingTree)) {
    throw new ChangeSetError('--base chooses the change set from history; it cannot be combined with --files, --staged or --working-tree');
  }
  if (head && (staged || workingTree)) throw new ChangeSetError('--head names a commit; --staged and --working-tree are measured against HEAD');

  /** @type {string[]} */
  const warnings = [];
  const headCommit = resolveCommit(dir, 'HEAD');
  const own = ownOutputPaths(dir, ownOutputs);
  const { shown: rulesShown, outside: rulesOutside } = rulesLocation(dir, rulesPath);

  // The head state, and the change set.
  /** @type {{kind: 'revision'|'index'|'working-tree', revision: string, label: string}} */
  let headState;
  let range;
  let changes;
  let baseRevision = null;
  if (staged || workingTree) {
    headState = staged
      ? { kind: 'index', revision: headCommit, label: 'index' }
      : { kind: 'working-tree', revision: headCommit, label: 'working-tree' };
    baseRevision = headCommit;
    range = { mode: files ? 'files' : staged ? 'staged' : 'working-tree', base: 'HEAD', baseSha: headCommit, head: headState.kind };
    changes = files ? null : diffChanges(dir, { cached: staged, worktree: workingTree });
  } else {
    const headSha = resolveCommit(dir, head ?? 'HEAD');
    headState = { kind: 'revision', revision: headSha, label: headSha };
    if (files) {
      range = { mode: 'files', head: head ?? 'HEAD', headSha };
    } else {
      let baseRef = base;
      let defaulted = false;
      if (!baseRef) {
        baseRef = defaultBranchRef(dir);
        defaulted = true;
        if (!baseRef) {
          throw new ChangeSetError('no --base given, and the default branch is not known here (origin/HEAD is not set). '
            + 'Name the base with --base <ref>, or the files with --files.');
        }
      }
      const baseSha = resolveCommit(dir, baseRef);
      const common = mergeBase(dir, baseSha, headSha);
      if (!common) throw new ChangeSetError(`${baseRef} and ${head ?? 'HEAD'} share no history, so there is no change between them to measure`);
      baseRevision = common;
      range = { mode: 'refs', base: baseRef, baseDefaulted: defaulted, baseSha, mergeBase: common, head: head ?? 'HEAD', headSha };
      changes = diffChanges(dir, { from: common, to: headSha });
    }
  }
  if (files) {
    changes = [...new Set(files.map((file) => String(file).split('\\').join('/').replace(/^\.\//, '')).filter(Boolean))]
      .map((file) => ({ status: 'given', path: file }));
  }
  // What this command writes is never part of what it measures.
  changes = changes.filter((change) => !own.has(change.path));

  // A state scanned in place only when it IS the checkout. Same rule as
  // hotspots: every path that differs must be a file this command wrote.
  const scanRevision = async (revision, fn) => {
    if (revision === headCommit) {
      const tree = new Set(filesOfState(dir, { revision }));
      const { changed, deleted } = workingTreeChanges(dir);
      const differs = deleted.length > 0 || changed.some((file) => !own.has(file) || tree.has(file));
      if (!differs) return fn(dir, 'the checkout, which matches the revision');
    }
    return withRevisionCheckout(dir, revision, (root) => fn(root, 'a temporary checkout of the revision'), warnings);
  };
  /** @param {'rules'|boolean} [autorun] */
  const read = (state, fileList, withRules = true, autorun = 'rules') => async (root, scannedAt) => {
    return { ...await scanSide(root, state, fileList, { rulesPath, rulesShown, rulesOutside, withRules, autorun }), scannedAt };
  };

  let headRead;
  if (headState.kind === 'index') {
    headRead = await withIndexCheckout(dir, (root) => read(headState, filesOfState(dir, { index: true }))(root, 'a temporary copy of the index'), warnings);
  } else if (headState.kind === 'working-tree') {
    const fileList = filesOfState(dir, { worktree: true }).filter((file) => !own.has(file));
    headRead = await read(headState, fileList)(dir, 'the working tree');
  } else {
    headRead = await scanRevision(headState.revision, read(headState, filesOfState(dir, { revision: headState.revision })));
  }

  let baseRead = null;
  if (scanBase && baseRevision && changes.length) {
    const baseState = { kind: /** @type {'revision'} */ ('revision'), revision: baseRevision, label: baseRevision };
    // Read with autorun exactly when the head was: the head's rules judge both sides.
    baseRead = await scanRevision(baseRevision, read(baseState, filesOfState(dir, { revision: baseRevision }), false,
      Boolean(headRead.side.autorun)));
  }

  const report = analyseImpact({
    changes,
    head: headRead.side,
    base: baseRead?.side ?? null,
    // The head's rules: the change is judged by the rules it would merge with.
    ruleFile: headRead.ruleFile,
    ...(testPatterns && testPatterns.length ? { testPatterns } : {}),
    options: { depth, ...(maxFiles ? { maxFiles } : {}) },
    range,
  });
  report.scannedAt = { head: headRead.scannedAt, base: baseRead?.scannedAt ?? null };
  report.warnings = warnings;
  // The head's rule file (with its baseline, if one lies beside it): the
  // receipt judges the change by it on both sides.
  return { report, head: headRead.side, base: baseRead?.side ?? null, ruleFile: headRead.ruleFile, rulesShown };
}
