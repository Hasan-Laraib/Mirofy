// `mirofy verify` against a real repository (row 6.116): read the diagram file,
// scan the working tree in place, read the mapping file, and hand all of it
// to the pure check in verify.mjs.
//
// The working tree is scanned as it stands, because a diagram is checked
// against the code a reader has in front of them. Citations name the HEAD
// commit only when the tree differs from it in nothing but the files this
// command reads or writes (the diagram, the mapping file, --out, --badge);
// any other change and they say `working-tree`, so no citation names a commit
// that does not hold the line it cites. `verifyForScan` checks against an
// existing scan instead, as `mirofy claims` does.
//
// Every path and diagram string in a message is the caller's input, so each
// goes through `inert()`, and `printable()` is the last pass over anything the
// CLI writes to a terminal.

import fs from 'node:fs';
import path from 'node:path';
import { inert, visible } from './autorun.mjs';
import { ChangeSetError, filesOfState, resolveCommit } from './git-history.mjs';
import { readWorkingSide } from './impact-repo.mjs';
import { revisionOfGraph } from './sarif.mjs';
import { diagramKind } from './verify-source.mjs';
import { MAPPING_FILE, VerifyError } from './verify-match.mjs';
import { checkDepth, DEFAULT_DEPTH, verifyDiagram } from './verify.mjs';

const RULE_FILE = 'architecture-rules.json';

// Every C0 control but the newline, DEL and the C1 controls.
const RAW_CONTROL = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g;

/**
 * A message for a terminal: every control character but the newline written
 * `\uXXXX`, every invisible character `\u{XXXX}`. Already-inert text passes
 * unchanged; this is the last pass, for text no one quoted.
 *
 * @param {unknown} message
 */
export function printable(message) {
  return visible(String(message ?? '').replace(RAW_CONTROL, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`));
}

/** A path compared by what it names: symlinked temp directories have two names. */
const canonical = (target) => {
  try { return fs.realpathSync.native(target); } catch { /* not there: resolve its directory */ }
  try { return path.join(fs.realpathSync.native(path.dirname(target)), path.basename(target)); } catch { return target; }
};

/**
 * A file as a report cites it: '/'-separated and relative to `dir` when it
 * lies inside it, else as given (relative names resolve against the working
 * directory).
 *
 * @param {string} dir
 * @param {string} file
 */
export function sourceName(dir, file) {
  const relative = path.relative(canonical(path.resolve(dir)), canonical(path.resolve(String(file)))).split(path.sep).join('/');
  const inside = relative !== '' && relative !== '..' && !relative.startsWith('../') && !path.isAbsolute(relative);
  return inside ? relative : String(file).split('\\').join('/');
}

/**
 * A diagram file's text and kind. A name that is not a Markdown or Mermaid
 * file, or names no file, is refused.
 *
 * @param {string} file
 * @returns {{text: string, markdown: boolean}}
 */
export function readDiagramFile(file) {
  const markdown = diagramKind(file) === 'markdown';
  let stat = null;
  try { stat = fs.statSync(file); } catch { stat = null; }
  if (!stat || !stat.isFile()) throw new VerifyError(`verify: no diagram at ${inert(file)}`);
  return { text: fs.readFileSync(file, 'utf8'), markdown };
}

/** A JSON file the caller named, or a VerifyError naming it. */
function readJsonFile(file, what) {
  if (!fs.existsSync(file)) throw new VerifyError(`verify: no ${what} at ${inert(file)}`);
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new VerifyError(`verify: could not read the ${what} at ${inert(file)}: ${inert(/** @type {any} */ (error).message)}`);
  }
}

/**
 * The mapping file: the one named, which must exist, else `<dir>/mirofy-verify.json`
 * when there is one. `{document: null, name: null}` when there is none.
 */
function mappingFileOf(dir, mappingPath) {
  const file = mappingPath ? path.resolve(mappingPath) : path.join(dir, MAPPING_FILE);
  if (!mappingPath && !fs.existsSync(file)) return { file: null, document: null, name: null };
  return { file, document: readJsonFile(file, 'mapping file'), name: sourceName(dir, file) };
}

/**
 * Check one diagram file against the working tree of `dir`, scanned in place.
 *
 * @param {string} dir the repository, or a directory inside it
 * @param {object} settings
 * @param {string} settings.diagram the diagram file, relative to the working directory or absolute
 * @param {number} [settings.depth]
 * @param {string} [settings.mappingPath] default `<dir>/mirofy-verify.json` when present
 * @param {string} [settings.rulesPath] whose acknowledgedGaps apply; default `architecture-rules.json` in `dir`
 * @param {string[]} [settings.ownOutputs] files this command writes; never code, never a change
 * @returns {Promise<{report: any, warnings: string[]}>}
 */
export async function verifyForRepository(dir, { diagram, depth = DEFAULT_DEPTH, mappingPath, rulesPath, ownOutputs = [] }) {
  checkDepth(depth);
  const { text, markdown } = readDiagramFile(diagram);
  try {
    resolveCommit(dir, 'HEAD');
  } catch (error) {
    if (!(error instanceof ChangeSetError)) throw error;
    throw new VerifyError(`verify: ${inert(dir)} is not a git repository with a commit; scan one, or pass --model and --graph`);
  }
  const mapping = mappingFileOf(dir, mappingPath);
  const own = [path.resolve(diagram), ...(mapping.file ? [mapping.file] : []), ...ownOutputs.map((file) => path.resolve(file))];
  const { side, ruleFile, commit } = await readWorkingSide(dir, { rulesPath, ownOutputs: own });
  const report = verifyDiagram({
    text, source: sourceName(dir, diagram), markdown,
    model: side.model, facts: side.facts, gaps: side.scanGaps, files: side.files, analysed: side.analysed,
    revision: side.state.label, commit, depth, mapping: mapping.document, mappingPath: mapping.name,
    acknowledgements: ruleFile?.acknowledgedGaps ?? [],
  });
  return { report, warnings: [] };
}

/**
 * Check one diagram file against an existing scan, as `mirofy claims` does:
 * the graph's own revision, the working tree's file list when `dir` is a
 * repository, and no commit.
 *
 * @param {string} dir the scanned directory: where the mapping and rule files are looked for
 * @param {object} settings
 * @param {string} settings.diagram
 * @param {string} settings.modelPath
 * @param {string} settings.graphPath
 * @param {number} [settings.depth]
 * @param {string} [settings.mappingPath]
 * @param {string} [settings.rulesPath]
 * @returns {{report: any, warnings: string[]}}
 */
export function verifyForScan(dir, { diagram, modelPath, graphPath, depth = DEFAULT_DEPTH, mappingPath, rulesPath }) {
  checkDepth(depth);
  const { text, markdown } = readDiagramFile(diagram);
  const model = readJsonFile(path.resolve(modelPath), 'system model');
  const graph = readJsonFile(path.resolve(graphPath), 'evidence graph');
  const rulesFile = rulesPath ? path.resolve(rulesPath) : path.join(dir, RULE_FILE);
  let acknowledgements = [];
  if (fs.existsSync(rulesFile)) {
    const rules = readJsonFile(rulesFile, 'rule file');
    // `null`, a number or a string is JSON, and holds no rule file's fields.
    if (rules === null || typeof rules !== 'object') throw new VerifyError(`verify: the rule file at ${inert(rulesFile)} is not a JSON object or array`);
    acknowledgements = Array.isArray(rules) ? [] : rules.acknowledgedGaps ?? [];
  }
  const mapping = mappingFileOf(dir, mappingPath);
  let files = null;
  try { files = filesOfState(dir, { worktree: true }); } catch { files = null; }
  const report = verifyDiagram({
    text, source: sourceName(dir, diagram), markdown,
    model, facts: graph?.facts ?? [], gaps: graph?.gaps ?? [], files,
    revision: revisionOfGraph(graph), commit: null, depth, mapping: mapping.document, mappingPath: mapping.name, acknowledgements,
  });
  return { report, warnings: [] };
}
