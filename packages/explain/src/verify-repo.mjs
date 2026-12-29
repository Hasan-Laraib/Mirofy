// `mirofy verify` against a real repository (row 6.116): read the diagram file,
// scan the working tree in place, read the mapping file, and hand all of it
// to the pure check in verify.mjs.
//
// The working tree is scanned as it stands, because a diagram is checked
// against the code a reader has in front of them. Citations name the HEAD
// commit only when the tree differs from it in nothing but the files this
// command reads or writes (the diagram, the mapping file, --out, --badge);
// any other change and they say `working-tree`, so no citation names a commit
// that does not hold the line it cites. That exemption holds only because an
// output is never allowed over a file the scan reads as code. `verifyForScan`
// checks against an existing scan instead, as `mirofy claims` does.
//
// Every path and diagram string in a message is the caller's input, so each
// goes through `inert()`, and `printable()` is the last pass over anything the
// CLI writes to a terminal.

import fs from 'node:fs';
import path from 'node:path';
import { inert, visible } from './autorun.mjs';
import { ChangeSetError, filesOfState, resolveCommit } from './git-history.mjs';
import { readWorkingSide } from './impact-repo.mjs';
import { COMPOSE_FILE, readByName } from './claims-scan.mjs';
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

/** `file` from `dir`, '/'-separated, or null when it does not lie inside `dir`. */
function within(dir, file) {
  const relative = path.relative(canonical(path.resolve(dir)), canonical(path.resolve(String(file)))).split(path.sep).join('/');
  const inside = relative !== '' && relative !== '..' && !relative.startsWith('../') && !path.isAbsolute(relative);
  return inside ? relative : null;
}

/**
 * A file as a report cites it: '/'-separated and relative to `dir` when it
 * lies inside it, else relative to the working directory (`../notes/arch.md`),
 * so no home directory reaches the output; absolute only when there is no
 * relative path at all (another drive). Relative names resolve against the
 * working directory.
 *
 * @param {string} dir
 * @param {string} file
 */
export function sourceName(dir, file) {
  const inside = within(dir, file);
  if (inside !== null) return inside;
  const full = canonical(path.resolve(String(file)));
  const fromHere = path.relative(canonical(process.cwd()), full);
  return (fromHere && !path.isAbsolute(fromHere) ? fromHere : full).split(path.sep).join('/');
}

/** Two names of one file, as the file system compares them. */
const sameFile = (a, b) => {
  const [x, y] = [canonical(path.resolve(a)), canonical(path.resolve(b))];
  return process.platform === 'win32' || process.platform === 'darwin' ? x.toLowerCase() === y.toLowerCase() : x === y;
};

/** Whether a path lies inside a `.git` directory (or is one): git's own files, never an output. */
const insideGit = (file) => canonical(path.resolve(String(file))).split(/[\\/]/)
  .some((segment) => (process.platform === 'win32' || process.platform === 'darwin' ? segment.toLowerCase() : segment) === '.git');

/**
 * The files this command will write, checked before anything is scanned: not
 * the diagram, not the mapping file, not the rule file it reads, not each
 * other, nothing inside `.git`, and not a file an import reader opens by its
 * name. `codeCited` checks the rest after the scan.
 *
 * @param {string} dir
 * @param {{diagram: string, mappingFile: string|null, rulesFile: string, out?: string|null, badge?: string|null}} files
 */
function checkOutputs(dir, { diagram, mappingFile, rulesFile, out = null, badge = null }) {
  const outputs = [['--out', out], ['--badge', badge]].filter(([, file]) => file);
  if (out && badge && sameFile(out, badge)) throw new VerifyError(`verify: --out and --badge name the same file, ${inert(sourceName(dir, out))}; name two`);
  for (const [flag, file] of outputs) {
    if (sameFile(file, diagram)) throw new VerifyError(`verify: ${flag} names the diagram itself, ${inert(sourceName(dir, file))}; writing there would replace it`);
    if (mappingFile && sameFile(file, mappingFile)) {
      throw new VerifyError(`verify: ${flag} names the mapping file, ${inert(sourceName(dir, file))}; writing there would replace it`);
    }
    // Read whether or not it exists yet: written, it would be the next run's rules.
    if (sameFile(file, rulesFile)) {
      throw new VerifyError(`verify: ${flag} names the rule file, ${inert(sourceName(dir, file))}; writing there would replace the rules it reads`);
    }
    if (insideGit(file)) {
      throw new VerifyError(`verify: ${flag} names ${inert(sourceName(dir, file))}, inside .git; git's own files are never an output`);
    }
    const name = within(dir, file);
    if (name !== null && readsByName(name)) throw codeOutput(flag, name);
  }
}

/** A name some reader opens wherever it lies: source an import reader opens, a package manifest, a Compose file. */
const readsByName = (name) => readByName(name) || path.posix.basename(name) === 'package.json' || COMPOSE_FILE.test(name);

const codeOutput = (flag, file) => new VerifyError(`verify: ${flag} names ${inert(file)}, a file the scan reads as code; `
  + 'writing there would replace it, so name a file outside the code');

/**
 * After the scan: an output a reader opened, or a fact or a gap of the scan
 * names, is a file the scan reads; refused before anything is written.
 */
function codeCited(dir, { out = null, badge = null }, { facts, gaps, inventoried = [] }) {
  const read = new Set([...inventoried, ...(facts ?? []).map((fact) => fact?.location?.path),
    ...(gaps ?? []).map((gap) => gap?.path)].filter(Boolean));
  for (const [flag, file] of [['--out', out], ['--badge', badge]]) {
    const name = file ? within(dir, file) : null;
    if (name !== null && read.has(name)) throw codeOutput(flag, name);
  }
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
  try {
    return { text: fs.readFileSync(file, 'utf8'), markdown };
  } catch (error) {
    const reason = /** @type {any} */ (error).code ?? /** @type {any} */ (error).message;
    throw new VerifyError(`verify: could not read the diagram at ${inert(file)}: ${inert(String(reason))}`);
  }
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

/** A rule file named explicitly must exist; the default one is read only when present. */
function checkRules(dir, rulesPath) {
  if (rulesPath && !fs.existsSync(path.resolve(rulesPath))) throw new VerifyError(`verify: no rule file at ${inert(sourceName(dir, rulesPath))}`);
}

/**
 * Write every output, or none: each text goes to a temporary file beside its
 * target first, and only when all of them are written are they renamed into
 * place. A rename that fails puts back what the earlier ones replaced (the
 * file as it was, or no file). Every temporary file is removed, and a failure
 * is a VerifyError naming the target, so a run that exits 2 leaves the outputs
 * as they were.
 *
 * @param {Array<[string, string]>} writes absolute target paths and their texts
 */
export function writeOutputs(writes) {
  const staged = [];
  const unwritable = (file, error) => new VerifyError(`verify: could not write ${inert(file)}: ${inert(String(error.code ?? error.message))}`);
  // An output is small, and only ever this command's own: kept to put back.
  const before = writes.map(([file]) => {
    try { return fs.readFileSync(file); } catch { return null; }
  });
  const putBack = (count) => {
    for (let index = 0; index < count; index += 1) {
      const [file] = writes[index];
      try {
        if (before[index] === null) fs.rmSync(file, { force: true }); else fs.writeFileSync(file, before[index]);
      } catch { /* the first failure is the one reported */ }
    }
  };
  try {
    for (const [index, [file, text]] of writes.entries()) {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const temporary = path.join(path.dirname(file), `.mirofy-verify-${process.pid}-${index}.tmp`);
        staged.push(temporary);
        fs.writeFileSync(temporary, text);
      } catch (error) {
        throw unwritable(file, error);
      }
    }
    for (const [index, [file]] of writes.entries()) {
      try {
        fs.renameSync(staged[index], file);
      } catch (error) {
        putBack(index);
        throw unwritable(file, error);
      }
      staged[index] = null;
    }
  } finally {
    for (const temporary of staged) if (temporary) fs.rmSync(temporary, { force: true });
  }
}

/**
 * Check one diagram file against the working tree of `dir`, scanned in place.
 *
 * `diagram`, `mappingPath`, `rulesPath`, `out` and `badge` are as a command
 * line names them: relative to the working directory, or absolute.
 * `ownOutputs`, as `readWorkingSide` takes them, are relative to `dir`.
 *
 * @param {string} dir the repository, or a directory inside it
 * @param {object} settings
 * @param {string} settings.diagram the diagram file
 * @param {number} [settings.depth]
 * @param {string} [settings.mappingPath] default `<dir>/mirofy-verify.json` when present; named, it must exist
 * @param {string} [settings.rulesPath] whose acknowledgedGaps apply; default `architecture-rules.json` in `dir`; named, it must exist
 * @param {string|null} [settings.out] the file the output will be written to, if any
 * @param {string|null} [settings.badge] the file the badge will be written to, if any
 * @param {string[]} [settings.ownOutputs] more files this command reads or writes
 * @returns {Promise<{report: any, warnings: string[]}>}
 */
export async function verifyForRepository(dir, { diagram, depth = DEFAULT_DEPTH, mappingPath, rulesPath, out = null, badge = null,
  ownOutputs = [] }) {
  checkDepth(depth);
  checkRules(dir, rulesPath);
  const { text, markdown } = readDiagramFile(diagram);
  try {
    resolveCommit(dir, 'HEAD');
  } catch (error) {
    if (!(error instanceof ChangeSetError)) throw error;
    throw new VerifyError(`verify: ${inert(dir)} is not a git repository with a commit; scan one, or pass --model and --graph`);
  }
  const mapping = mappingFileOf(dir, mappingPath);
  const rulesFile = rulesPath ? path.resolve(rulesPath) : path.join(dir, RULE_FILE);
  checkOutputs(dir, { diagram, mappingFile: mapping.file, rulesFile, out, badge });
  // Every path absolute here: readWorkingSide resolves its own against `dir`.
  const own = [diagram, mapping.file, out, badge].filter(Boolean).map((file) => path.resolve(String(file)))
    .concat(ownOutputs.map((file) => path.resolve(dir, file)));
  const { side, ruleFile, commit } = await readWorkingSide(dir, { rulesPath, ownOutputs: own });
  codeCited(dir, { out, badge }, { facts: side.facts, gaps: [...side.scanGaps, ...(side.autorun?.gaps ?? [])], inventoried: side.inventoried });
  const report = verifyDiagram({
    text, source: sourceName(dir, diagram), markdown,
    model: side.model, facts: side.facts, gaps: side.scanGaps, files: side.files, analysed: side.analysed,
    revision: side.state.label, commit, depth, mapping: mapping.document, mappingPath: mapping.name,
    acknowledgements: ruleFile?.acknowledgedGaps ?? [], unresolved: side.unresolved,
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
 * @param {string|null} [settings.out]
 * @param {string|null} [settings.badge]
 * @returns {{report: any, warnings: string[]}}
 */
export function verifyForScan(dir, { diagram, modelPath, graphPath, depth = DEFAULT_DEPTH, mappingPath, rulesPath, out = null, badge = null }) {
  checkDepth(depth);
  checkRules(dir, rulesPath);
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
  checkOutputs(dir, { diagram, mappingFile: mapping.file, rulesFile, out, badge });
  codeCited(dir, { out, badge }, { facts: graph?.facts, gaps: graph?.gaps });
  let files = null;
  try { files = filesOfState(dir, { worktree: true }); } catch { files = null; }
  const report = verifyDiagram({
    text, source: sourceName(dir, diagram), markdown,
    model, facts: graph?.facts ?? [], gaps: graph?.gaps ?? [], files,
    revision: revisionOfGraph(graph), commit: null, depth, mapping: mapping.document, mappingPath: mapping.name, acknowledgements,
  });
  return { report, warnings: [] };
}
