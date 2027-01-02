#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The diagram-type registry, imported dynamically so a broken installation
// still reaches `doctor`: a static import of a missing file kills the process
// before it can say which files are missing. Every OTHER command refuses to
// run without it (see the guard above the command switch) -- an absent
// registry once read as an empty type list, and `render workflow` answered
// 'Unknown diagram type "workflow". Expected one of: ' with nothing after it.
let registry = null;
try {
  registry = await import('../renderers/shared/diagram-types.mjs');
} catch (error) {
  if (error?.code !== 'ERR_MODULE_NOT_FOUND' || !String(error?.url ?? error?.message).includes('diagram-types.mjs')) {
    throw error;
  }
}
const DIAGRAM_TYPES = registry?.DIAGRAM_TYPES ?? [];
const diagramType = (type) => registry?.diagramType(type);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const skillRoot = path.resolve(__dirname, '..');
// Reported to MCP clients as the server version. Read from the manifest rather
// than repeated, because a hardcoded one drifts: packages/mcp said 0.1.0 while
// the package was on 0.5.5.
const VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(skillRoot, 'package.json'), 'utf8')).version;
  } catch { return '0.0.0'; }
})();

const TYPES = new Set(DIAGRAM_TYPES);

/**
 * How this program was actually invoked.
 *
 * Every usage line used to begin with a bare `mirofy`, which is a command that
 * only exists once the package is installed. Somebody running it from a clone
 * -- which the README tells them to do, because it works with no install -- was
 * being handed instructions they could not paste.
 *
 * npm sets npm_command when it runs a bin, and process.argv[1] is the script
 * otherwise. Neither is guesswork about the user's shell; both are what
 * happened.
 */
function invokedAs() {
  const script = process.argv[1] ?? '';
  if (/[\\\/]node_modules[\\\/]/.test(script) || /[\\\/]\.bin[\\\/]/.test(script)) return 'mirofy';
  if (script.endsWith('mirofy.mjs')) {
    const relative = path.relative(process.cwd(), script).split(path.sep).join('/');
    // A path that climbs out of the working directory is longer than it is
    // useful; fall back to the name the installed command would have.
    return relative && !relative.startsWith('..') ? `node ${relative}` : 'mirofy';
  }
  return 'mirofy';
}

const SELF = invokedAs();

function usage() {
  return `Usage:
  ${SELF} map [directory] [output.html] [--out dir] [--quiet] [--autorun]   map a repository end to end
  ${SELF} tree [directory] [output.html] [--depth 3] [--out dir] [--repo-url url --revision sha]   draw a repository's directory tree
  ${SELF} class [directory] [output.html] [--out dir] [--revision sha [--repo-url url]] [--max-classes 200]   draw a repository's class hierarchy (a clean checkout is cited at HEAD)
  ${SELF} erd [directory] [output.html] [--out dir] [--revision sha [--repo-url url]] [--max-tables 150]   draw a database schema from SQL migrations or schema.prisma (a clean checkout is cited at HEAD)
  ${SELF} render <type> <input.json> [output.html] [--quality standard|showcase] [--repo-root path]
  ${SELF} compare architecture <base.json> <head.json> [output.html] [--receipt path] [--json] [--quality standard|showcase] [--repo-root path]
  ${SELF} deliver <type> <input.json> [output.html] [--json] [--open] [--quality standard|showcase] [--repo-root path]
  ${SELF} preview <type> <input.json> [output.html] [--no-open] [--quality standard|showcase] [--repo-root path]
  ${SELF} validate <type> <input.json> [--json] [--layout-json] [--quality standard|showcase] [--repo-root path]
  ${SELF} inspect <type> <input.json>
  ${SELF} check <output.html>
  ${SELF} mcp [--model scan/model.json] [--graph scan/evidence-graph.json] [--allow-network]
  ${SELF} explain <verb> [args] [--json] [--depth N]   callers, dependencies, downstream, upstream, path, find, orphans, gaps, summary (impact: deprecated alias of downstream)
  ${SELF} assert [--rules architecture-rules.json] [--json | --format text|json|sarif] [--allow-unproven] [--baseline file] [--update-baseline [--reason text]]   check rules; a baseline fails only new violations
  ${SELF} claims <file.json|-> [--model scan/model.json] [--graph scan/evidence-graph.json] [--rules architecture-rules.json] [--json | --format text|json|markdown] [--ci] [--allow-unproven]   check structured claims (imports, depends-on, path-exists, no-path, no-cycle, route-exists, uses-package, service-exists, calls) against the scan: pass, fail or unproven, each cited
  ${SELF} verify <diagram.md|diagram.mmd> [directory] [--repo path] [--model scan/model.json --graph scan/evidence-graph.json] [--rules path] [--mapping mirofy-verify.json] [--depth 1] [--format text|json|markdown|mermaid] [--block n] [--out file] [--badge file.svg] [--json] [--ci]   check each arrow of a Mermaid flowchart against the code: proven (a dependency path within --depth hops, cited), contradicted (no path, nothing unread in the way) or unproven (with the reason), and the dependencies between drawn boxes it leaves out; --ci exits 1 on a contradicted arrow
  ${SELF} timeline [--limit 5] [--top 15] [--since <git-date>] [--json]
  ${SELF} hotspots [directory] [output.html] [--repo path] [--since 12.months] [--max-commits N] [--top 10] [--format text|json|html] [--json] [--out dir] [--min-revs 2] [--min-coupling-revs 5] [--min-shared 5] [--min-coupling 30] [--max-changeset 30]   churn × complexity × fan-in, and change coupling, from git history
  ${SELF} lanes [ref...] [--repo path] [--base ref] [--scope name=glob,glob]... [--prove "cmd" [--setup "cmd"] [--share dir]... [--timeout seconds]] [--test-pattern glob]... [--format text|json|markdown|html] [--out file] [--budget 24] [--theme light|dark] [--lang en] [--json] [--ci]   (html: one offline page of the base architecture with each lane lettered) which parallel branches (or planned scopes) collide, break together or must merge in order, every finding cited; --prove runs your command on each side and on the merge in temporary checkouts ({tests} expands to the tests each side reaches, by impact's test patterns unless --test-pattern names others; --share links a directory such as node_modules into each; --timeout default 600); --ci exits 1 on a conflict or a pair that breaks together
  ${SELF} impact [directory] [output.html] [--repo path] [--base ref] [--head ref] [--files a,b | --files -] [--staged | --working-tree] [--depth N] [--max-files 5000] [--test-pattern glob] [--rules path] [--no-base-scan] [--top 40] [--format text|json|markdown|html] [--json] [--out dir]   what a change reaches by imports: files, components, tests, cycles and rules, every link cited
  ${SELF} receipt [directory] [--repo path] [--staged | --range base..head] [--claims file|-] [--rules path] [--baseline file | --no-baseline] [--prove "cmd" [--setup "cmd"] [--share dir]... [--timeout seconds]] [--test-pattern glob]... [--max-files 5000] [--top 40] [--format text|json|markdown|html] [--out file] [--budget 24] [--theme light|dark] [--lang en] [--ci] [--allow-unproven] [--allow-gate-changes]   one receipt for a change (default: the working tree against HEAD): the architecture delta, what it reaches, the rules it crosses, the claims checked, and Proof only when you pass --prove
${GATE_USAGE.map((line) => `  ${SELF} gate ${line}`).join(NEWLINE)}
${GUARD_USAGE.map((line) => `  ${SELF} guard ${line}`).join(NEWLINE)}
  ${SELF} autorun [directory] [--format text|json|markdown|html] [--out file] [--theme light|dark] [--lang en] [--no-blame] [--ci]   what the repository runs by itself and when (agent hooks and MCP servers, editor tasks, devcontainer commands, install scripts, git hooks, CI events and steps, permission grants), each cited with the commit that added it, and hidden Unicode in instruction files; nothing is run; --ci exits 1 on hidden Unicode (html: one offline page, the map)
  ${SELF} scent backfill|tidy|--why <path> [directory] [--since spec] [--now iso] [--no-spread] [--format text|markdown|json] [--json]   scent — marks that fade, from reverts: which files were reverted recently, and which files import them
  ${SELF} timeline --diagram <out.timeline.json> [--title text] [--events 60]   tags and hotfix/revert/incident commits as a timeline
  ${SELF} drift --base <graph.json> --head <graph.json> [--json] [--markdown]
  ${SELF} delta --base <rev> --head <rev> [--repo path] [--format html|svg|json|markdown] [--out file | --out-dir dir] [--theme light|dark] [--lang en] [--budget 24]   draw what changed between two revisions
  ${SELF} delta --base-scan <dir> --head-scan <dir> [same options]   the same, from two existing scans
  ${SELF} visual-check <output.html> [--json]
  ${SELF} guide [scenario or question] [--json] [--lang en|zh]
  ${SELF} brands [name, alias, domain, or category] [--json]
  ${SELF} brands capture <url> [--json]
  ${SELF} examples
  ${SELF} doctor
  ${SELF} demo [output-directory]
  ${SELF} init [type] [output.json]
  ${SELF} import mermaid <input.mmd> [output.json] [--json]
  ${SELF} import trace <trace.json> [output.json] [--json]
  ${SELF} repair <type> <input.json> [output.json] --safe [--json]

Types:
  ${DIAGRAM_TYPES.join(', ')}
`;
}

function fail(message, code = 2) {
  console.error(message);
  process.exit(code);
}

function rendererPath(type) {
  if (!TYPES.has(type)) {
    fail(`Unknown diagram type "${type}". Expected one of: ${[...TYPES].join(', ')}`);
  }
  return path.join(skillRoot, diagramType(type).renderer);
}

function runNode(args, options = {}) {
  return spawnSync(process.execPath, args, {
    cwd: options.cwd || process.cwd(),
    encoding: 'utf8',
    stdio: options.stdio || 'inherit',
    env: options.env ? { ...process.env, ...options.env } : process.env,
  });
}

function extractQualityArgs(args) {
  const rest = [];
  let quality;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--quality') {
      quality = args[index + 1];
      if (!quality || quality.startsWith('--')) fail('--quality requires standard or showcase.');
      index += 1;
      continue;
    }
    if (arg.startsWith('--quality=')) {
      quality = arg.slice('--quality='.length);
      if (!quality) fail('--quality requires standard or showcase.');
      continue;
    }
    rest.push(arg);
  }
  if (quality !== undefined && !['standard', 'showcase'].includes(quality)) {
    fail(`Unknown quality profile "${quality}". Expected standard or showcase.`);
  }
  return { rest, quality };
}

// --repo-root is REPEATABLE for multi-repository documents:
//   --repo-root <path>              the single-repository form, unchanged
//   --repo-root <id>=<path>  ...    one per declared repository
//
// The id half is kept verbatim rather than resolved, because only the part
// after `=` is a path. Resolving the whole token would turn "api=/src/api"
// into a path that does not exist and report it as an unreadable checkout.
function extractRepoRootArgs(args) {
  const rest = [];
  const repoRoots = [];
  const take = (value) => {
    const match = /^([A-Za-z][A-Za-z0-9_-]*)=(.+)$/.exec(value);
    repoRoots.push(match ? `${match[1]}=${path.resolve(match[2])}` : path.resolve(value));
  };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--repo-root') {
      const value = args[index + 1];
      if (!value || value.startsWith('--')) fail('--repo-root requires a repository path, or <id>=<path>.');
      take(value);
      index += 1;
      continue;
    }
    if (arg.startsWith('--repo-root=')) {
      const value = arg.slice('--repo-root='.length);
      if (!value) fail('--repo-root requires a repository path, or <id>=<path>.');
      take(value);
      continue;
    }
    rest.push(arg);
  }
  // One root stays a bare string so every existing caller and message is
  // unchanged; several become the list the resolver keys by id.
  const repoRoot = repoRoots.length === 0 ? undefined
    : repoRoots.length === 1 && !repoRoots[0].includes('=') ? repoRoots[0]
      : repoRoots;
  return { rest, repoRoot };
}

function rendererEnv(quality, repoRoot, diagnosticJson = false) {
  return {
    ...(quality ? { MIROFY_QUALITY_PROFILE: quality } : {}),
    // Several roots cross the process boundary newline-separated. A comma
    // or path separator would be ambiguous -- Windows paths contain the
    // one and colons the other -- while a newline cannot appear in a path
    // on any platform this supports.
    ...(repoRoot ? { MIROFY_REPO_ROOT: Array.isArray(repoRoot) ? repoRoot.join(String.fromCharCode(10)) : repoRoot } : {}),
    ...(diagnosticJson ? { MIROFY_DIAGNOSTIC_FORMAT: 'json' } : {}),
  };
}

function diagnostic({ code, message, subject = {}, evidence = {}, supportedFixes = [], severity = 'error' }) {
  return {
    code,
    severity,
    message,
    subject,
    evidence,
    supportedFixes,
  };
}

function inputDiagnostic(error, inputPath) {
  const isSyntax = error instanceof SyntaxError;
  return diagnostic({
    code: isSyntax ? 'input/json-parse' : 'input/read',
    message: isSyntax
      ? `Input JSON could not be parsed: ${error.message}`
      : `Input could not be read: ${error.message}`,
    subject: { input: inputPath },
    evidence: {
      ...(error?.code ? { systemCode: error.code } : {}),
      reason: error.message,
    },
    supportedFixes: [isSyntax
      ? 'repair the JSON syntax and run validation again'
      : 'provide one readable JSON input file'],
  });
}

function rendererFailure(result) {
  if (result.error) {
    return {
      error: 'Renderer process could not start.',
      diagnostics: [diagnostic({
        code: 'internal/renderer-process',
        message: 'Renderer process could not start.',
        evidence: { reason: result.error.message },
      })],
    };
  }
  try {
    const payload = JSON.parse((result.stderr || '').trim());
    if (payload?.ok === false && Array.isArray(payload.diagnostics) && payload.diagnostics.length) {
      return {
        error: payload.error || payload.diagnostics[0].message,
        diagnostics: payload.diagnostics,
      };
    }
  } catch {
    // The diagnostic boundary is intentionally fail-closed. Never copy a raw
    // Node stack into a machine receipt when a renderer exits unexpectedly.
  }
  return {
    error: 'Renderer failed before emitting a structured diagnostic.',
    diagnostics: [diagnostic({
      code: 'internal/unclassified',
      message: 'Renderer failed before emitting a structured diagnostic.',
      evidence: { exitCode: result.status ?? 1 },
    })],
  };
}

const COMPOSITION_CHECKS = new Set([
  'label_route_clearance',
  'relationship_crossings',
  'relationship_corridors',
  'container_border_runs',
  'route_rhythm',
]);

const CHECK_FIXES = {
  single_svg: ['remove additional SVG roots so the artifact contains exactly one diagram SVG'],
  finite_svg: ['replace non-finite coordinates before rendering again'],
  orthogonal_arrows: ['use renderer-supported orthogonal routing controls'],
  legend_clearance: ['move the route or enlarge the viewBox so relationships do not enter the legend'],
};

const COMPOSITION_FIXES = {
  'composition/proper-crossing': ['adjust route/via or channel coordinates so unrelated relationships use separate corridors'],
  'composition/ambiguous-corridor': ['adjust route/via or channel coordinates so unrelated relationships do not visually merge'],
  'composition/container-border-run': ['route across the frame perpendicularly through a clear opening'],
  'composition/label-route-clearance': ['adjust labelAt, labelDx, labelDy, labelSegment, message y, or the other relationship route'],
  'composition/desktop-readability': ['reduce the viewBox width, shorten node copy, widen affected nodes, or split the diagram so node context remains at least 6px at a 1440px desktop viewport'],
  'composition/micro-segment': ['move the route/channel/via point so every visible segment is at least 8px'],
  'composition/short-interior-segment': ['move the route/channel/via point so every interior turn has at least 16px'],
};

function checkerDiagnostics(checker) {
  const diagnostics = [];
  for (const issue of checker?.composition?.issues || []) {
    if (issue.severity !== 'error') continue;
    const { severity, code, relationship, ...evidence } = issue;
    diagnostics.push(diagnostic({
      code,
      severity,
      message: `Final artifact failed ${code}.`,
      subject: relationship ? { relationship } : { check: 'composition' },
      evidence,
      supportedFixes: COMPOSITION_FIXES[code] || [],
    }));
  }
  for (const check of checker?.checks || []) {
    if (check.ok || COMPOSITION_CHECKS.has(check.name)) continue;
    diagnostics.push(diagnostic({
      code: `artifact/${check.name.replaceAll('_', '-')}`,
      message: (check.details || []).find(Boolean) || `Final artifact failed ${check.name}.`,
      subject: { check: check.name },
      evidence: { details: check.details || [] },
      supportedFixes: CHECK_FIXES[check.name] || [],
    }));
  }
  return diagnostics.length ? diagnostics : [diagnostic({
    code: 'artifact/check-failed',
    message: 'Final artifact check failed without a classified diagnostic.',
    subject: { check: 'unknown' },
    evidence: {},
  })];
}

function formatDiagnostics(error, diagnostics = []) {
  if (!diagnostics.length) return error;
  return [
    error,
    ...diagnostics.map((entry) => {
      const fix = entry.supportedFixes?.length ? ` Fix: ${entry.supportedFixes.join('; ')}.` : '';
      return `[${entry.code}] ${entry.message}${fix}`;
    }),
  ].join('\n');
}

// Loaded on demand, and only when --repo-root is actually passed.
//
// This was a static import at the top of the file -- the one non-Node import
// here -- and it made every verb depend on the whole renderer module graph
// resolving. On an incomplete installation that turned `doctor`, the verb
// whose entire job is to diagnose an incomplete installation, into an
// unhandled ERR_MODULE_NOT_FOUND stack trace. A user with a broken install
// got Node internals instead of the list of what was missing.
async function assertEvidenceType(type, repoRoot) {
  if (!repoRoot) return;
  const { supportsRepositoryEvidence } = await import('../renderers/shared/repository-evidence.mjs');
  if (!supportsRepositoryEvidence(type)) {
    fail(`--repo-root is not supported for ${type} diagrams.`);
  }
}

function exitFrom(result) {
  if (result.error) fail(result.error.message, 1);
  process.exit(result.status ?? 1);
}

function reportCompareFailure({ json, stage, error, code = 'delta/internal', details = {}, status = 1 }) {
  const receipt = {
    schemaVersion: 1,
    ok: false,
    command: 'compare',
    type: 'architecture',
    stage,
    error,
    diagnostics: [{
      code,
      severity: 'error',
      message: error,
      subject: details.side ? { side: details.side, ...(details.path ? { path: details.path } : {}) } : {},
      evidence: Object.fromEntries(Object.entries(details).filter(([key]) => !['side', 'path', 'supportedFixes'].includes(key))),
      supportedFixes: details.supportedFixes || [],
    }],
  };
  if (json) console.log(JSON.stringify(receipt, null, 2));
  else console.error(formatDiagnostics(error, receipt.diagnostics));
  process.exitCode = status;
}

function extractCompareOptions(args) {
  const positional = [];
  let receipt;
  let json = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--json') {
      json = true;
      continue;
    }
    if (arg === '--receipt') {
      receipt = args[index + 1];
      if (!receipt || receipt.startsWith('--')) fail('--receipt requires a JSON output path.');
      index += 1;
      continue;
    }
    if (arg.startsWith('--receipt=')) {
      receipt = arg.slice('--receipt='.length);
      if (!receipt) fail('--receipt requires a JSON output path.');
      continue;
    }
    if (arg.startsWith('--')) fail(`Unknown compare option "${arg}".`);
    positional.push(arg);
  }
  return { positional, receipt, json };
}

function compareReceiptPath(outputPath) {
  const extension = path.extname(outputPath);
  return extension ? `${outputPath.slice(0, -extension.length)}.receipt.json` : `${outputPath}.receipt.json`;
}

function compareCommitError(message, code, details = {}) {
  const error = new Error(message);
  error.compareStage = 'commit';
  error.compareCode = code;
  error.compareDetails = details;
  return error;
}

function commitComparePair({ htmlCandidate, receiptCandidate, outputPath, receiptPath, stagingDirectory }) {
  const targets = [
    { label: 'HTML artifact', target: outputPath, candidate: htmlCandidate, backup: path.join(stagingDirectory, '.previous-output') },
    { label: 'receipt', target: receiptPath, candidate: receiptCandidate, backup: path.join(stagingDirectory, '.previous-receipt') },
  ];

  // Preflight the whole pair before moving either trusted target. This avoids
  // replacing the HTML and only then discovering that its receipt destination
  // cannot be committed (for example, because it is a directory).
  for (const item of targets) {
    if (!fs.existsSync(item.target)) continue;
    const existing = fs.lstatSync(item.target);
    if (!existing.isFile()) {
      throw compareCommitError(
        `Could not commit Architecture Delta: existing ${item.label} target is not a regular file.`,
        'delta/commit-target',
        {
          target: path.basename(item.target),
          targetType: existing.isDirectory() ? 'directory' : 'non-file',
          supportedFixes: [`choose a regular-file path for the ${item.label}`],
        },
      );
    }
  }

  const backedUp = [];
  const committed = [];
  try {
    for (const item of targets) {
      if (!fs.existsSync(item.target)) continue;
      fs.renameSync(item.target, item.backup);
      backedUp.push(item);
    }
    for (const item of targets) {
      fs.renameSync(item.candidate, item.target);
      committed.push(item);
    }
  } catch (cause) {
    const rollbackErrors = [];
    for (const item of [...committed].reverse()) {
      try {
        fs.rmSync(item.target, { force: true });
      } catch (error) {
        rollbackErrors.push(`${item.label}: remove failed (${error.message})`);
      }
    }
    for (const item of [...backedUp].reverse()) {
      try {
        if (fs.existsSync(item.target)) fs.rmSync(item.target, { force: true });
        fs.renameSync(item.backup, item.target);
      } catch (error) {
        rollbackErrors.push(`${item.label}: restore failed (${error.message})`);
      }
    }
    throw compareCommitError(
      rollbackErrors.length
        ? 'Architecture Delta pair commit failed and its previous files could not be fully restored.'
        : 'Architecture Delta pair commit failed; the previous files were restored.',
      rollbackErrors.length ? 'delta/commit-rollback-failed' : 'delta/commit-failed',
      {
        reason: cause.message,
        ...(rollbackErrors.length ? { rollbackErrors } : {}),
        supportedFixes: ['check that both output paths are writable regular files, then retry'],
      },
    );
  }
}

function renderValidatedArchitecture(inputPath, outputPath, quality, repoRoot) {
  const render = runNode([rendererPath('architecture'), inputPath, outputPath], {
    stdio: 'pipe',
    env: rendererEnv(quality, repoRoot, true),
  });
  if (render.status !== 0) {
    const failure = rendererFailure(render);
    const error = new Error(failure.error);
    error.compareStage = 'input';
    error.compareStatus = render.status ?? 1;
    error.diagnostics = failure.diagnostics;
    throw error;
  }
  const check = runNode([path.join(skillRoot, 'scripts/check-render-output.mjs'), outputPath], { stdio: 'pipe' });
  if (check.status !== 0) {
    const error = new Error('Validated snapshot failed final artifact checks.');
    error.compareStage = 'check';
    error.compareStatus = check.status ?? 1;
    try {
      error.checker = JSON.parse(check.stdout);
      error.diagnostics = checkerDiagnostics(error.checker);
    } catch {
      error.diagnostics = [];
    }
    throw error;
  }
  const artifact = fs.readFileSync(outputPath);
  return {
    artifact,
    html: artifact.toString('utf8'),
    checks: JSON.parse(check.stdout),
    sourceEvidence: sourceEvidenceFromArtifact(artifact),
  };
}

async function commandCompare(args) {
  const { resolveOutputPath } = await import('../renderers/shared/output-path.mjs');
  const qualityArgs = extractQualityArgs(args);
  const repoArgs = extractRepoRootArgs(qualityArgs.rest);
  const options = extractCompareOptions(repoArgs.rest);
  const [type, baseInput, headInput, requestedOutput] = options.positional;
  if (type !== 'architecture' || !baseInput || !headInput || options.positional.length > 4) fail(usage());
  let deltaRuntime;
  try {
    deltaRuntime = await import(pathToFileURL(path.join(skillRoot, 'delta/architecture-delta.mjs')).href);
  } catch (error) {
    reportCompareFailure({ json: options.json, stage: 'prepare', error: 'Architecture compare runtime is unavailable.', code: 'delta/runtime-missing', details: { reason: error.message, supportedFixes: ['install the complete Mirofy skill package'] } });
    return;
  }
  const {
    ArchitectureDeltaError,
    annotateArchitectureSideSvg,
    buildDeltaSvg,
    canonicalArchitecture,
    canonicalArchitectureJson,
    compareArchitecture,
    extractArchitectureSvg,
    extractArtifactCss,
    renderArchitectureDeltaHtml,
    validateArchitectureDeltaHtml,
  } = deltaRuntime;

  const basePath = path.resolve(baseInput);
  const headPath = path.resolve(headInput);
  let outputPath;
  try {
    ({ outputPath } = resolveOutputPath({
      requestedOutput,
      defaultOutput: 'architecture-delta.html',
      inputPaths: [basePath, headPath],
    }));
  } catch (error) {
    const outputDiagnostic = error.mirofyDiagnostics?.[0];
    reportCompareFailure({
      json: options.json,
      stage: 'prepare',
      error: error.message,
      code: outputDiagnostic?.code || 'output/path-resolution',
      details: {
        ...(outputDiagnostic?.subject || {}),
        ...(outputDiagnostic?.evidence || {}),
        supportedFixes: outputDiagnostic?.supportedFixes || ['choose a safe output path and retry'],
      },
    });
    return;
  }
  let receiptPath;
  try {
    ({ outputPath: receiptPath } = resolveOutputPath({
      requestedOutput: options.receipt || compareReceiptPath(outputPath),
      defaultOutput: compareReceiptPath(outputPath),
      inputPaths: [basePath, headPath],
      otherOutputPaths: [outputPath],
    }));
  } catch (error) {
    const outputDiagnostic = error.mirofyDiagnostics?.[0];
    reportCompareFailure({
      json: options.json,
      stage: 'prepare',
      error: error.message,
      code: outputDiagnostic?.code || 'output/path-resolution',
      details: {
        ...(outputDiagnostic?.subject || {}),
        ...(outputDiagnostic?.evidence || {}),
        supportedFixes: outputDiagnostic?.supportedFixes || ['choose a safe receipt path and retry'],
      },
    });
    return;
  }
  let baseBuffer;
  let headBuffer;
  let base;
  let head;
  try {
    baseBuffer = fs.readFileSync(basePath);
    base = JSON.parse(baseBuffer.toString('utf8'));
  } catch (error) {
    reportCompareFailure({ json: options.json, stage: 'input', error: `Could not read base input: ${error.message}`, code: 'delta/base-input', details: { side: 'base', reason: error.message } });
    return;
  }
  try {
    headBuffer = fs.readFileSync(headPath);
    head = JSON.parse(headBuffer.toString('utf8'));
  } catch (error) {
    reportCompareFailure({ json: options.json, stage: 'input', error: `Could not read head input: ${error.message}`, code: 'delta/head-input', details: { side: 'head', reason: error.message } });
    return;
  }

  const outputDirectory = path.dirname(outputPath);
  if (path.dirname(receiptPath) !== outputDirectory) {
    reportCompareFailure({ json: options.json, stage: 'prepare', error: 'The compare receipt must be written beside the HTML artifact.', code: 'delta/receipt-directory', details: { supportedFixes: ['choose a --receipt path in the same directory as output.html'] } });
    return;
  }
  try {
    fs.mkdirSync(outputDirectory, { recursive: true });
  } catch (error) {
    reportCompareFailure({ json: options.json, stage: 'prepare', error: `Could not create compare output directory: ${error.message}`, code: 'delta/output-directory', details: { reason: error.message } });
    return;
  }

  let stagingDirectory;
  try {
    stagingDirectory = fs.mkdtempSync(path.join(outputDirectory, '.mirofy-compare-'));
  } catch (error) {
    reportCompareFailure({ json: options.json, stage: 'prepare', error: `Could not create compare candidate: ${error.message}`, code: 'delta/candidate-directory', details: { reason: error.message } });
    return;
  }

  const baseCandidate = path.join(stagingDirectory, 'base.html');
  const headCandidate = path.join(stagingDirectory, 'head.html');
  const rawBaseCandidate = path.join(stagingDirectory, 'base.raw.html');
  const rawHeadCandidate = path.join(stagingDirectory, 'head.raw.html');
  const canonicalBaseInput = path.join(stagingDirectory, 'base.architecture.json');
  const canonicalHeadInput = path.join(stagingDirectory, 'head.architecture.json');
  const htmlCandidate = path.join(stagingDirectory, path.basename(outputPath));
  const receiptCandidate = path.join(stagingDirectory, path.basename(receiptPath));

  try {
    let baseResult;
    let headResult;
    try {
      renderValidatedArchitecture(basePath, rawBaseCandidate, qualityArgs.quality, repoArgs.repoRoot);
    } catch (error) {
      const diagnosticEntry = error.diagnostics?.[0];
      reportCompareFailure({
        json: options.json,
        stage: error.compareStage || 'validate',
        error: `Base snapshot failed validation: ${error.message}`,
        code: diagnosticEntry?.code || 'delta/base-validation',
        details: { side: 'base', ...(diagnosticEntry?.subject?.path ? { path: diagnosticEntry.subject.path } : {}), ...(diagnosticEntry?.evidence || {}), supportedFixes: diagnosticEntry?.supportedFixes || [] },
        status: error.compareStatus || 1,
      });
      return;
    }
    try {
      renderValidatedArchitecture(headPath, rawHeadCandidate, qualityArgs.quality, repoArgs.repoRoot);
    } catch (error) {
      const diagnosticEntry = error.diagnostics?.[0];
      reportCompareFailure({
        json: options.json,
        stage: error.compareStage || 'validate',
        error: `Head snapshot failed validation: ${error.message}`,
        code: diagnosticEntry?.code || 'delta/head-validation',
        details: { side: 'head', ...(diagnosticEntry?.subject?.path ? { path: diagnosticEntry.subject.path } : {}), ...(diagnosticEntry?.evidence || {}), supportedFixes: diagnosticEntry?.supportedFixes || [] },
        status: error.compareStatus || 1,
      });
      return;
    }

    // Validation must see the exact authored inputs. Only after both sides
    // pass do we canonicalize their collection order for deterministic SVG
    // geometry and stable artifact bytes.
    fs.writeFileSync(canonicalBaseInput, JSON.stringify(canonicalArchitecture(base)));
    fs.writeFileSync(canonicalHeadInput, JSON.stringify(canonicalArchitecture(head)));
    baseResult = renderValidatedArchitecture(canonicalBaseInput, baseCandidate, qualityArgs.quality, repoArgs.repoRoot);
    headResult = renderValidatedArchitecture(canonicalHeadInput, headCandidate, qualityArgs.quality, repoArgs.repoRoot);

    const semanticHash = (diagram) => createHash('sha256').update(canonicalArchitectureJson(diagram)).digest('hex');
    let compareIr;
    try {
      compareIr = compareArchitecture(base, head, {
        baseRawSha256: createHash('sha256').update(baseBuffer).digest('hex'),
        headRawSha256: createHash('sha256').update(headBuffer).digest('hex'),
        baseSemanticSha256: semanticHash(base),
        headSemanticSha256: semanticHash(head),
        baseBytes: baseBuffer.byteLength,
        headBytes: headBuffer.byteLength,
        baseVerified: Boolean(baseResult.sourceEvidence),
        headVerified: Boolean(headResult.sourceEvidence),
      });
    } catch (error) {
      if (!(error instanceof ArchitectureDeltaError)) throw error;
      reportCompareFailure({ json: options.json, stage: 'compare', error: error.message, code: error.code, details: error.details });
      return;
    }

    const baseSourceSvg = extractArchitectureSvg(baseResult.html);
    const headSourceSvg = extractArchitectureSvg(headResult.html);
    const baseSvg = annotateArchitectureSideSvg(baseSourceSvg, compareIr, 'base');
    const headSvg = annotateArchitectureSideSvg(headSourceSvg, compareIr, 'head');
    const deltaSvg = buildDeltaSvg(baseSourceSvg, headSourceSvg, compareIr);
    // Raw input hashes and byte counts belong in the sidecar receipt, not the
    // artifact. Keeping them out makes formatting-only input rewrites produce
    // the exact same canonical review HTML and artifact hash.
    const artifactIr = {
      ...compareIr,
      base: Object.fromEntries(Object.entries(compareIr.base).filter(([key]) => !['rawSha256', 'bytes'].includes(key))),
      head: Object.fromEntries(Object.entries(compareIr.head).filter(([key]) => !['rawSha256', 'bytes'].includes(key))),
    };
    const html = renderArchitectureDeltaHtml({
      receipt: artifactIr,
      baseSvg,
      deltaSvg,
      headSvg,
      baseHtml: baseResult.html,
      headHtml: headResult.html,
      artifactCss: extractArtifactCss(headResult.html),
    });
    const deltaValidation = validateArchitectureDeltaHtml(html, artifactIr);
    fs.writeFileSync(htmlCandidate, html);
    const artifact = fs.readFileSync(htmlCandidate);
    const baseChecks = baseResult.checks.checks.filter((check) => check.ok).length;
    const headChecks = headResult.checks.checks.filter((check) => check.ok).length;
    const finalReceipt = {
      ...compareIr,
      artifact: { sha256: createHash('sha256').update(artifact).digest('hex'), bytes: artifact.byteLength },
      validation: {
        checksPassed: baseChecks + headChecks + deltaValidation.checksPassed,
        checkCount: baseResult.checks.checks.length + headResult.checks.checks.length + deltaValidation.checkCount,
        baseComposition: baseResult.checks.composition.status,
        headComposition: headResult.checks.composition.status,
      },
    };
    fs.writeFileSync(receiptCandidate, `${JSON.stringify(finalReceipt, null, 2)}\n`);

    try {
      const currentOutput = resolveOutputPath({
        requestedOutput,
        defaultOutput: 'architecture-delta.html',
        inputPaths: [basePath, headPath],
      }).outputPath;
      resolveOutputPath({
        requestedOutput: options.receipt || compareReceiptPath(currentOutput),
        defaultOutput: compareReceiptPath(currentOutput),
        inputPaths: [basePath, headPath],
        otherOutputPaths: [currentOutput],
      });
    } catch (error) {
      const outputDiagnostic = error.mirofyDiagnostics?.[0];
      reportCompareFailure({
        json: options.json,
        stage: 'commit',
        error: error.message,
        code: outputDiagnostic?.code || 'output/path-resolution',
        details: {
          ...(outputDiagnostic?.subject || {}),
          ...(outputDiagnostic?.evidence || {}),
          supportedFixes: outputDiagnostic?.supportedFixes || ['restore safe output paths and retry'],
        },
      });
      return;
    }

    commitComparePair({ htmlCandidate, receiptCandidate, outputPath, receiptPath, stagingDirectory });
    if (options.json) console.log(JSON.stringify(finalReceipt, null, 2));
    else {
      console.log(`compared architecture ${outputPath}`);
      console.log(`${finalReceipt.validation.checksPassed}/${finalReceipt.validation.checkCount} checks; completeness ${finalReceipt.completeness}; ${finalReceipt.proofLevel}; sha256 ${finalReceipt.artifact.sha256.slice(0, 12)}`);
      console.log(`receipt ${receiptPath}`);
    }
  } catch (error) {
    if (error instanceof ArchitectureDeltaError) {
      reportCompareFailure({ json: options.json, stage: 'artifact', error: error.message, code: error.code, details: error.details });
    } else if (error.compareStage === 'commit') {
      reportCompareFailure({
        json: options.json,
        stage: error.compareStage,
        error: error.message,
        code: error.compareCode,
        details: error.compareDetails,
      });
    } else {
      reportCompareFailure({ json: options.json, stage: 'internal', error: 'Architecture compare failed before commit.', code: 'delta/internal', details: { reason: error.message } });
    }
  } finally {
    try {
      fs.rmSync(stagingDirectory, { recursive: true, force: true });
    } catch (error) {
      console.error(`Warning: could not remove compare staging directory: ${error.message}`);
    }
  }
}

/** `--format <name>`; the default is the interactive artifact. */
function extractFormatArg(args) {
  const rest = [];
  let format = 'html';
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--format') {
      format = args[i + 1];
      i += 1;
      continue;
    }
    rest.push(args[i]);
  }
  if (format !== 'html' && format !== 'svg-static') {
    fail(`--format must be html or svg-static (got ${JSON.stringify(format)}).`);
  }
  return { format, rest };
}

async function commandRender(args) {
  const formatArgs = extractFormatArg(args);
  const qualityArgs = extractQualityArgs(formatArgs.rest);
  const repoArgs = extractRepoRootArgs(qualityArgs.rest);
  const [type, input, output] = repoArgs.rest;
  if (!type || !input) fail(usage());
  await assertEvidenceType(type, repoArgs.repoRoot);

  if (formatArgs.format === 'svg-static') {
    await renderStaticSvg({ type, input, output, quality: qualityArgs.quality, repoRoot: repoArgs.repoRoot });
    return;
  }

  const result = runNode([rendererPath(type), input, ...(output ? [output] : [])], {
    env: rendererEnv(qualityArgs.quality, repoArgs.repoRoot),
  });
  if (result.status !== 0) exitFrom(result);
}

/**
 * Render the interactive artifact, then reduce it to a standalone SVG.
 *
 * Deliberately derived rather than laid out again. A second layout path would
 * be a second thing to keep correct, and the first time the two disagreed the
 * static export would quietly stop matching the diagram it claims to be.
 */
async function renderStaticSvg({ type, input, output, quality, repoRoot }) {
  const [{ toStaticSvg }, { resolveTokens }] = await Promise.all([
    import('../renderers/shared/svg-static.mjs'),
    import(bundledModule('viewer/src/tokens/tokens.mjs')),
  ]);

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-svg-static-'));
  const intermediate = path.join(scratch, 'artifact.html');
  // The intermediate render is scaffolding, not output. Its "wrote <temp
  // path>" line would tell the caller about a file that is deleted moments
  // later, so its stdout is captured and only surfaced on failure.
  const result = runNode([rendererPath(type), input, intermediate], {
    env: rendererEnv(quality, repoRoot),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.status !== 0) exitFrom(result);

  const artifact = fs.readFileSync(intermediate, 'utf8');

  // Taken from the artifact rather than from the source document, so the
  // static export always agrees with the interactive one about which preset
  // was applied -- including whatever the renderer does with an absent value.
  const preset = /<html[^>]*\sdata-preset="([^"]*)"/.exec(artifact)?.[1] ?? 'classic';

  // LIGHT, deliberately. A static SVG carries no background rectangle, so it is
  // read on whatever ground it is pasted onto -- a README, a pull request, a
  // Figma board -- and those are overwhelmingly light. Dark tokens would put
  // near-white text on near-white paper. Until this line existed the theme was
  // decided by which base block came last in the token list, which happened to
  // be light; it is now chosen rather than inherited from an accident.
  const { tokens, matchedPreset } = resolveTokens(preset, 'light');
  if (preset !== 'classic' && !matchedPreset) {
    // A preset the schema accepts but the palette has no block for would
    // silently export in the classic colours, which is the bug this replaced.
    fail(`svg-static: no palette for preset "${preset}". The schema accepts it, so `
      + 'a block for it is missing from packages/viewer/src/tokens/tokens.mjs.');
  }

  const staticSvg = toStaticSvg(artifact, { tokens });
  if (staticSvg.unresolved.length > 0) {
    // An unresolved custom property is an element with no colour, and a
    // silently colourless diagram is worse than a refusal.
    fail(`svg-static: ${staticSvg.unresolved.length} unresolved custom propert`
      + `${staticSvg.unresolved.length === 1 ? 'y' : 'ies'}: ${staticSvg.unresolved.join(', ')}`);
  }

  const target = output || `${input.replace(/\.json$/i, '')}.svg`;
  fs.writeFileSync(target, staticSvg.svg);
  fs.rmSync(scratch, { recursive: true, force: true });
  console.log(`svg-static: wrote ${target} (${Math.round(staticSvg.bytes / 1024)} KB, `
    + `${staticSvg.rulesKept} style rules kept, ${staticSvg.rulesDropped} dropped)`);
}

function reportDeliveryFailure({ json, stage, type, input, output, error, diagnostics = [], status = 1, checker }) {
  const receipt = {
    schemaVersion: 1,
    ok: false,
    command: 'deliver',
    stage,
    type,
    input,
    output,
    error,
    diagnostics,
    ...(checker ? { checker } : {}),
  };
  if (json) console.log(JSON.stringify(receipt, null, 2));
  else console.error(formatDiagnostics(error, diagnostics));
  process.exitCode = status;
}

function reportValidateFailure({ json, stage, type, input, error, diagnostics = [], status = 1, checker }) {
  const receipt = {
    schemaVersion: 1,
    ok: false,
    command: 'validate',
    stage,
    type,
    input,
    error,
    diagnostics,
    ...(checker ? { checker } : {}),
  };
  if (json) console.log(JSON.stringify(receipt, null, 2));
  else console.error(formatDiagnostics(error, diagnostics));
  process.exitCode = status;
}

function sourceEvidenceFromArtifact(artifact) {
  const html = artifact.toString('utf8');
  const match = html.match(/<script id="mirofy-source-evidence-data" type="application\/json">([\s\S]*?)<\/script>/);
  if (!match) return null;
  const evidence = JSON.parse(match[1]);
  if (evidence?.verified !== true || !evidence.repository?.url || !evidence.repository?.revision || !Number.isInteger(evidence.referenceCount)) {
    throw new Error('Rendered source evidence receipt is incomplete.');
  }
  return evidence;
}

function engineeringProfileFromArtifact(artifact) {
  const match = artifact.toString('utf8').match(/<svg[^>]*\sdata-engineering-profile="([^"]+)"/);
  return match ? match[1] : null;
}

async function commandDeliver(args) {
  const { resolveOutputPath } = await import('../renderers/shared/output-path.mjs');
  const qualityArgs = extractQualityArgs(args);
  const repoArgs = extractRepoRootArgs(qualityArgs.rest);
  const json = repoArgs.rest.includes('--json');
  const open = repoArgs.rest.includes('--open');
  const knownOptions = new Set(['--json', '--open']);
  const unknown = repoArgs.rest.filter((arg) => arg.startsWith('--') && !knownOptions.has(arg));
  if (unknown.length) fail(`Unknown deliver option "${unknown[0]}".`);
  const positional = repoArgs.rest.filter((arg) => !knownOptions.has(arg));
  const [type, input, requestedOutput] = positional;
  if (!type || !input || positional.length > 3) fail(usage());
  await assertEvidenceType(type, repoArgs.repoRoot);

  const renderer = rendererPath(type);
  const inputPath = path.resolve(input);
  let specification;
  let diagram;
  try {
    specification = fs.readFileSync(inputPath);
    diagram = JSON.parse(specification.toString('utf8'));
  } catch (error) {
    const repair = inputDiagnostic(error, inputPath);
    reportDeliveryFailure({
      json,
      stage: 'input',
      type,
      input: inputPath,
      output: path.resolve(requestedOutput || `${type}.html`),
      error: `Could not read delivery input "${inputPath}": ${error.message}`,
      diagnostics: [repair],
    });
    return;
  }

  const authoredOutput = typeof diagram?.meta?.output === 'string' && diagram.meta.output
    ? diagram.meta.output
    : undefined;
  let outputPath;
  try {
    ({ outputPath } = resolveOutputPath({
      requestedOutput,
      authoredOutput,
      defaultOutput: `${type}.html`,
      inputPaths: [inputPath],
    }));
  } catch (error) {
    const attemptedOutput = path.resolve(requestedOutput || authoredOutput || `${type}.html`);
    reportDeliveryFailure({
      json,
      stage: 'prepare',
      type,
      input: inputPath,
      output: attemptedOutput,
      error: error.message,
      diagnostics: error.mirofyDiagnostics || [diagnostic({
        code: 'output/path-resolution',
        message: error.message,
        subject: { output: attemptedOutput },
        evidence: { ...(error?.code ? { systemCode: error.code } : {}) },
        supportedFixes: ['choose a safe output path and retry'],
      })],
    });
    return;
  }
  const outputDirectory = path.dirname(outputPath);
  try {
    fs.mkdirSync(outputDirectory, { recursive: true });
  } catch (error) {
    const message = `Could not create delivery directory "${outputDirectory}": ${error.message}`;
    reportDeliveryFailure({
      json,
      stage: 'prepare',
      type,
      input: inputPath,
      output: outputPath,
      error: message,
      diagnostics: [diagnostic({
        code: 'delivery/prepare-directory',
        message,
        subject: { outputDirectory },
        evidence: { ...(error?.code ? { systemCode: error.code } : {}), reason: error.message },
        supportedFixes: ['choose a writable output directory'],
      })],
    });
    return;
  }

  // Keep the candidate beside the target so the final rename is one
  // same-filesystem commit. A render or artifact-check failure never touches
  // an existing trusted output.
  let stagingDirectory;
  try {
    stagingDirectory = fs.mkdtempSync(path.join(outputDirectory, '.mirofy-delivery-'));
  } catch (error) {
    const message = `Could not create a delivery candidate beside "${outputPath}": ${error.message}`;
    reportDeliveryFailure({
      json,
      stage: 'prepare',
      type,
      input: inputPath,
      output: outputPath,
      error: message,
      diagnostics: [diagnostic({
        code: 'delivery/prepare-candidate',
        message,
        subject: { output: outputPath },
        evidence: { ...(error?.code ? { systemCode: error.code } : {}), reason: error.message },
        supportedFixes: ['choose a writable output directory on the target filesystem'],
      })],
    });
    return;
  }
  const candidatePath = path.join(stagingDirectory, path.basename(outputPath));
  const specificationSnapshotPath = path.join(stagingDirectory, 'specification.snapshot.json');

  try {
    try {
      fs.writeFileSync(specificationSnapshotPath, specification, { flag: 'wx' });
    } catch (error) {
      const message = `Could not freeze the delivery specification: ${error.message}`;
      reportDeliveryFailure({
        json,
        stage: 'prepare',
        type,
        input: inputPath,
        output: outputPath,
        error: message,
        diagnostics: [diagnostic({
          code: 'delivery/freeze-specification',
          message,
          subject: { input: inputPath },
          evidence: { ...(error?.code ? { systemCode: error.code } : {}), reason: error.message },
          supportedFixes: ['choose a writable output directory on the target filesystem'],
        })],
      });
      return;
    }

    const render = runNode([renderer, specificationSnapshotPath, candidatePath], {
      stdio: 'pipe',
      env: rendererEnv(qualityArgs.quality, repoArgs.repoRoot, true),
    });
    if (render.status !== 0) {
      const failure = rendererFailure(render);
      reportDeliveryFailure({
        json,
        stage: 'render',
        type,
        input: inputPath,
        output: outputPath,
        error: failure.error,
        diagnostics: failure.diagnostics,
        status: render.status ?? 1,
      });
      return;
    }

    const check = runNode([path.join(skillRoot, 'scripts/check-render-output.mjs'), candidatePath], {
      stdio: 'pipe',
    });
    if (check.status !== 0) {
      if (check.stderr) process.stderr.write(check.stderr);
      let checker;
      try {
        checker = JSON.parse(check.stdout);
        checker.file = outputPath;
      } catch {
        checker = { ok: false, file: outputPath, diagnostic: check.stdout.trim() };
      }
      reportDeliveryFailure({
        json,
        stage: 'check',
        type,
        input: inputPath,
        output: outputPath,
        error: 'Final artifact check failed; the previous artifact was preserved.',
        diagnostics: checkerDiagnostics(checker),
        status: check.status ?? 1,
        checker,
      });
      return;
    }

    let result;
    try {
      result = JSON.parse(check.stdout);
    } catch (error) {
      const message = `Could not parse the successful artifact-check receipt: ${error.message}`;
      reportDeliveryFailure({
        json,
        stage: 'receipt',
        type,
        input: inputPath,
        output: outputPath,
        error: message,
        diagnostics: [diagnostic({
          code: 'delivery/receipt-invalid',
          message,
          subject: { output: outputPath },
          evidence: { reason: error.message },
        })],
      });
      return;
    }
    let artifact;
    try {
      artifact = fs.readFileSync(candidatePath);
    } catch (error) {
      const message = `Could not read the verified delivery candidate: ${error.message}`;
      reportDeliveryFailure({
        json,
        stage: 'receipt',
        type,
        input: inputPath,
        output: outputPath,
        error: message,
        diagnostics: [diagnostic({
          code: 'delivery/candidate-unreadable',
          message,
          subject: { output: outputPath },
          evidence: { ...(error?.code ? { systemCode: error.code } : {}), reason: error.message },
        })],
      });
      return;
    }
    let sourceEvidence;
    try {
      sourceEvidence = sourceEvidenceFromArtifact(artifact);
    } catch (error) {
      const message = `Could not read the repository evidence receipt: ${error.message}`;
      reportDeliveryFailure({
        json,
        stage: 'receipt',
        type,
        input: inputPath,
        output: outputPath,
        error: message,
        diagnostics: [diagnostic({
          code: 'delivery/evidence-receipt-invalid',
          message,
          subject: { output: outputPath },
          evidence: { reason: error.message },
        })],
      });
      return;
    }
    const engineeringProfile = engineeringProfileFromArtifact(artifact);
    const receipt = {
      schemaVersion: 1,
      ok: true,
      command: 'deliver',
      type,
      input: inputPath,
      output: outputPath,
      specification: {
        sha256: createHash('sha256').update(specification).digest('hex'),
        bytes: specification.byteLength,
      },
      artifact: {
        sha256: createHash('sha256').update(artifact).digest('hex'),
        bytes: artifact.byteLength,
      },
      validation: {
        checksPassed: result.checks.filter((checkItem) => checkItem.ok).length,
        checkCount: result.checks.length,
        compositionProfile: result.composition.profile,
        compositionStatus: result.composition.status,
        ...(engineeringProfile ? { engineeringProfile } : {}),
        errors: result.composition.summary.errors,
        warnings: result.composition.summary.warnings,
      },
      ...(sourceEvidence ? {
        evidence: {
          verified: true,
          repository: sourceEvidence.repository.url,
          revision: sourceEvidence.repository.revision,
          references: sourceEvidence.referenceCount,
        },
      } : {}),
    };

    try {
      resolveOutputPath({
        requestedOutput,
        authoredOutput,
        defaultOutput: `${type}.html`,
        inputPaths: [inputPath],
      });
    } catch (error) {
      reportDeliveryFailure({
        json,
        stage: 'commit',
        type,
        input: inputPath,
        output: outputPath,
        error: error.message,
        diagnostics: error.mirofyDiagnostics || [diagnostic({
          code: 'output/path-resolution',
          message: error.message,
          subject: { output: outputPath },
          evidence: { ...(error?.code ? { systemCode: error.code } : {}) },
          supportedFixes: ['restore a safe output path and retry'],
        })],
      });
      return;
    }

    try {
      fs.renameSync(candidatePath, outputPath);
    } catch (error) {
      const message = `Could not commit verified delivery "${outputPath}": ${error.message}`;
      reportDeliveryFailure({
        json,
        stage: 'commit',
        type,
        input: inputPath,
        output: outputPath,
        error: message,
        diagnostics: [diagnostic({
          code: 'delivery/commit',
          message,
          subject: { output: outputPath },
          evidence: { ...(error?.code ? { systemCode: error.code } : {}), reason: error.message },
          supportedFixes: ['choose a replaceable file target on the same writable filesystem'],
        })],
      });
      return;
    }

    if (open) {
      try {
        const { openArtifact } = await import('./open-artifact.mjs');
        receipt.open = openArtifact(outputPath);
      } catch {
        receipt.open = {
          requested: true,
          status: 'unsupported',
          target: outputPath,
          method: null,
        };
      }
      if (receipt.open.status !== 'opened') {
        console.error(`Could not open the verified artifact (${receipt.open.status}). Open it manually: ${outputPath}`);
      }
    }

    if (json) {
      console.log(JSON.stringify(receipt, null, 2));
    } else {
      console.log(`delivered ${type} ${outputPath}`);
      const engineering = receipt.validation.engineeringProfile
        ? `; engineering ${receipt.validation.engineeringProfile}: pass`
        : '';
      console.log(`${receipt.validation.checksPassed}/${receipt.validation.checkCount} artifact checks; composition ${receipt.validation.compositionProfile}: ${receipt.validation.compositionStatus}${engineering}; sha256 ${receipt.artifact.sha256.slice(0, 12)}`);
      if (receipt.open?.status === 'opened') console.log(`opened ${outputPath}`);
    }
  } finally {
    try {
      fs.rmSync(stagingDirectory, { recursive: true, force: true });
    } catch (error) {
      console.error(`Warning: could not remove delivery staging directory "${stagingDirectory}": ${error.message}`);
    }
  }
}

async function commandPreview(args) {
  const qualityArgs = extractQualityArgs(args);
  const repoArgs = extractRepoRootArgs(qualityArgs.rest);
  const noOpen = repoArgs.rest.includes('--no-open');
  const knownOptions = new Set(['--no-open']);
  const unknown = repoArgs.rest.filter((arg) => arg.startsWith('--') && !knownOptions.has(arg));
  if (unknown.length) fail(`Unknown preview option "${unknown[0]}".`);
  const positional = repoArgs.rest.filter((arg) => !knownOptions.has(arg));
  const [type, input, output] = positional;
  if (!type || !input || positional.length > 3) fail(usage());
  await assertEvidenceType(type, repoArgs.repoRoot);
  rendererPath(type);

  let runPreview;
  try {
    ({ runPreview } = await import('./preview.mjs'));
  } catch (error) {
    fail(`Could not load live preview: ${error.message}`, 1);
  }
  try {
    await runPreview({
      type,
      input,
      output,
      quality: qualityArgs.quality,
      repoRoot: repoArgs.repoRoot,
      open: !noOpen,
    });
  } catch (error) {
    fail(`Could not start live preview: ${error.message}`, 1);
  }
}

/**
 * Serve the mapped repository to an agent over MCP, on stdio.
 *
 * The paths default to ./scan, which is where `map --out ./scan` writes, and
 * they resolve against the CALLER's working directory rather than anything
 * near this file. The version that shipped in the repository resolved them
 * against its own checkout root, which is correct for exactly one user.
 *
 * stdout is the protocol channel. Nothing may be written there that is not a
 * JSON-RPC message -- a stray line is a parse error in the client rather than
 * a message anyone reads -- so every diagnostic here goes to stderr.
 */
/**
 * The four evidence commands, run from the bundled `explain` package.
 *
 * These were written, tested and shipped inside the tarball, and no user could
 * reach any of them: they existed only as root-repo npm scripts, so they ran
 * for someone who had cloned the monorepo and for nobody else. Worse, the
 * README advertised all four in the product's own voice, which made the
 * project's front page a claim its artifact did not support.
 *
 * Each one already accepted the flags it needed; only its DEFAULTS pointed at
 * the monorepo. `--root` is passed here so an installed copy reads the
 * repository the user is standing in rather than its own node_modules, and it
 * is the same flag name the scan pipeline already uses for the same idea.
 *
 * @param {string} name  the bin under explain/bin/
 * @param {string[]} argv
 * @param {{root?: boolean}} [options]  root:false for a command that takes explicit paths
 */
function commandExplainTool(name, argv, options = {}) {
  const script = pipelineStep(`explain/bin/${name}.mjs`);
  if (!script) {
    fail(`This build has no ${name} step.${NEWLINE}${NEWLINE}`
      + 'Run it from a checkout, or reinstall mirofy-cli -- the published package '
      + 'carries the pipeline under core/pipeline/.');
  }
  // `--root` is prepended, never appended: a user's own --root must win, and
  // the bins take the LAST value for a repeated flag.
  const rooted = options.root === false ? argv : ['--root', process.cwd(), ...argv];
  const step = spawnSync(process.execPath, [script, ...rooted],
    { cwd: process.cwd(), stdio: 'inherit' });
  process.exit(step.status ?? 1);
}

/**
 * `mirofy claims <file.json|-> ...`: structured claims against the scan, in this
 * process. Without --ci it reports and exits 0; with --ci it exits 1 on a failed
 * claim and on an unproven one unless --allow-unproven. 2: input it cannot read.
 */
async function commandClaims(argv) {
  const flags = {};
  const positional = [];
  const VALUED = new Set(['--model', '--graph', '--rules', '--format']);
  let json = false;
  let ci = false;
  let allowUnproven = false;
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i];
    if (value === '--json') { json = true; continue; }
    if (value === '--ci') { ci = true; continue; }
    if (value === '--allow-unproven') { allowUnproven = true; continue; }
    if (VALUED.has(value)) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) fail(`claims: ${value} needs a value.`);
      flags[value.slice(2)] = next;
      i += 1;
      continue;
    }
    if (value.startsWith('--')) fail(`claims: unknown flag ${value}.${NEWLINE}${NEWLINE}${usage()}`);
    positional.push(value);
  }
  if (!positional.length) fail('claims: name a claims file, or - to read one from stdin.');
  if (positional.length > 1) fail(`claims: one claims file at a time, not ${positional.length}.`);
  let format = flags.format ?? 'text';
  if (!['text', 'json', 'markdown'].includes(format)) {
    fail(`claims: --format must be text, json or markdown, not ${JSON.stringify(format)}.`);
  }
  if (json) {
    if (flags.format !== undefined && flags.format !== 'json') {
      fail(`claims: --json and --format ${flags.format} ask for two outputs; give one (--json is --format json).`);
    }
    format = 'json';
  }

  const cwd = process.cwd();
  const modelPath = path.resolve(flags.model ?? path.join(cwd, 'scan', 'model.json'));
  const graphPath = path.resolve(flags.graph ?? path.join(cwd, 'scan', 'evidence-graph.json'));
  const rulesPath = path.resolve(flags.rules ?? path.join(cwd, 'architecture-rules.json'));
  const readJson = (file, what, hint) => {
    if (!fs.existsSync(file)) fail(`claims: no ${what} at ${file}.${hint ? ` ${hint}` : ''}`);
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      return fail(`claims: could not read the ${what} at ${file}: ${error.message}`);
    }
  };
  const model = readJson(modelPath, 'system model', 'Run `mirofy map .` to produce one.');
  const graph = readJson(graphPath, 'evidence graph',
    'Claims are checked against its facts and gaps; run `mirofy map .` to produce one.');
  let acknowledgements = [];
  if (fs.existsSync(rulesPath)) {
    const ruleDocument = readJson(rulesPath, 'rule file');
    // `null`, a number or a string is JSON, and holds no rule file's fields.
    if (ruleDocument === null || typeof ruleDocument !== 'object') {
      fail(`claims: the rule file at ${rulesPath} is not a JSON object or array: it holds ${JSON.stringify(ruleDocument)}.`);
    }
    acknowledgements = Array.isArray(ruleDocument) ? [] : ruleDocument.acknowledgedGaps ?? [];
  }

  let document;
  try {
    document = JSON.parse(positional[0] === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(positional[0], 'utf8'));
  } catch (error) {
    fail(`claims: could not read ${positional[0] === '-' ? 'the claims on stdin' : `the claims at ${positional[0]}`}: ${error.message}`);
  }

  // One loop, so the scan's record of computed import specifiers grows by one site, not five.
  const [{ checkClaims, ClaimError }, { renderClaimsAnswer, renderClaimsMarkdown, claimsFootnote },
    { revisionOfGraph }, { filesOfState }] = await Promise.all(['claims', 'claims-view', 'sarif', 'git-history']
    .map((name) => import(bundledModule(`explain/src/${name}.mjs`))));
  let files = null;
  try { files = filesOfState(cwd, { worktree: true }); } catch { files = null; }

  let report;
  try {
    report = checkClaims({
      claims: document, model, facts: graph.facts ?? [], gaps: graph.gaps ?? [], revision: revisionOfGraph(graph),
      files, acknowledgements, allowUnproven,
    });
  } catch (error) {
    if (!(error instanceof ClaimError)) throw error;
    fail(String(error.message).startsWith('claims: ') ? error.message : `claims: ${error.message}`);
  }

  if (format === 'json') {
    console.log(JSON.stringify(report, null, 2));
  } else if (format === 'markdown') {
    const { lines, summary } = renderClaimsMarkdown(report);
    console.log([...lines, '', summary, '', claimsFootnote(report)].join(NEWLINE));
  } else {
    console.log(renderClaimsAnswer(report));
  }
  process.exitCode = ci && !report.ok ? 1 : 0;
}

/**
 * `mirofy verify <diagram> [directory]`: each arrow of a Mermaid flowchart
 * checked against the code, in this process. Without --ci it reports and
 * exits 0; with --ci it exits 1 on a contradicted arrow. 2: input it cannot
 * read, with nothing written. Files are written only once the whole report and
 * every output are complete.
 */
async function commandVerify(argv) {
  // One loop, so the scan's record of computed import specifiers grows by one site.
  const [{ verifyForRepository, verifyForScan, printable, sourceName, writeOutputs }, view, { VerifyError }, { ClaimError }, { ChangeSetError },
    { inert, inertJson }] = await Promise.all(['verify-repo', 'verify-view', 'verify-match', 'claims', 'git-history', 'autorun']
    .map((name) => import(bundledModule(`explain/src/${name}.mjs`))));
  const stop = (message) => fail(printable(message));
  const flags = {};
  const positional = [];
  const VALUED = new Set(['--repo', '--model', '--graph', '--rules', '--mapping', '--depth', '--format', '--block', '--out', '--badge']);
  let json = false;
  let ci = false;
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i];
    if (value === '--json') { json = true; continue; }
    if (value === '--ci') { ci = true; continue; }
    if (VALUED.has(value)) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) stop(`verify: ${value} needs a value.`);
      flags[value.slice(2)] = next;
      i += 1;
      continue;
    }
    if (value.startsWith('--')) stop(`verify: unknown flag ${inert(value)}.${NEWLINE}${NEWLINE}${usage()}`);
    positional.push(value);
  }
  if (!positional.length) stop('verify: name a diagram file (.md, .markdown, .mdx, .mmd or .mermaid).');
  if (positional.length > 2) stop(`verify: one diagram file and at most one directory, not ${positional.length} arguments.`);
  if (positional[1] !== undefined && flags.repo !== undefined) stop('verify: give the directory once: as an argument or with --repo.');
  let format = flags.format ?? 'text';
  if (!['text', 'json', 'markdown', 'mermaid'].includes(format)) {
    stop(`verify: --format must be text, json, markdown or mermaid, not ${inert(format)}.`);
  }
  if (json) {
    if (flags.format !== undefined && flags.format !== 'json') {
      stop(`verify: --json and --format ${inert(flags.format)} ask for two outputs; give one (--json is --format json).`);
    }
    format = 'json';
  }
  let block = null;
  if (flags.block !== undefined) {
    if (format !== 'mermaid') stop('verify: --block chooses the block --format mermaid redraws; it applies only with --format mermaid.');
    if (!/^[1-9][0-9]*$/.test(flags.block)) stop(`verify: --block is a block number from 1, not ${inert(flags.block)}.`);
    block = Number(flags.block) - 1;
  }
  if ((flags.model === undefined) !== (flags.graph === undefined)) {
    stop('verify: --model and --graph name one existing scan together; give both, or neither to scan the directory.');
  }
  const depth = flags.depth === undefined ? 1 : /^[0-9]+$/.test(flags.depth) ? Number(flags.depth) : flags.depth;

  const dir = path.resolve(flags.repo ?? positional[1] ?? '.');
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) stop(`verify: no directory at ${inert(dir)}.`);
  const outFile = flags.out === undefined ? null : path.resolve(flags.out);
  const badgeFile = flags.badge === undefined ? null : path.resolve(flags.badge);
  for (const [name, file] of [['--out', outFile], ['--badge', badgeFile]]) {
    if (file && fs.existsSync(file) && fs.statSync(file).isDirectory()) stop(`verify: ${name} names a directory: ${inert(file)}. Name a file.`);
  }
  const diagram = positional[0];
  const settings = { diagram, depth, mappingPath: flags.mapping === undefined ? undefined : path.resolve(flags.mapping),
    rulesPath: flags.rules === undefined ? undefined : path.resolve(flags.rules), out: outFile, badge: badgeFile };

  let result;
  let output;
  let badge = null;
  try {
    result = flags.model !== undefined
      ? verifyForScan(dir, { ...settings, modelPath: flags.model, graphPath: flags.graph })
      : await verifyForRepository(dir, settings);
    const { report } = result;
    // JSON leaves a right-to-left override or a tag character as it is; inertJson writes each as a \uXXXX escape.
    output = format === 'json' ? inertJson(report)
      : format === 'markdown' ? view.renderVerifyMarkdown(report)
        : format === 'mermaid' ? view.renderVerifyMermaid(report, { block })
          : view.renderVerifyText(report);
    if (!output.endsWith(NEWLINE)) output += NEWLINE;
    if (badgeFile) badge = view.renderVerifyBadge(report);
  } catch (error) {
    if (!(error instanceof VerifyError || error instanceof ClaimError || error instanceof ChangeSetError)) throw error;
    const message = String(error.message);
    stop(message.startsWith('verify: ') ? message : `verify: ${message}`);
  }

  const { report, warnings } = result;
  // Both or neither: each is written beside its target and renamed into place
  // only once both are written. A failed write is input it cannot use (2),
  // never a stack trace that --ci would read as a contradiction (1).
  try {
    writeOutputs([[outFile, output], [badgeFile, badge]].filter(([file]) => file));
  } catch (error) {
    if (!(error instanceof VerifyError)) throw error;
    stop(String(error.message));
  }
  for (const warning of warnings) process.stderr.write(`mirofy verify: warning: ${printable(warning)}${NEWLINE}`);
  if (outFile) {
    const { proven = 0, contradicted = 0, unproven = 0, omitted = 0 } = report.counts ?? {};
    // Relative to the directory, as the report cites files, so no home path is printed; prose, so its quotes stay plain.
    console.log(`mirofy verify: ${proven} proven, ${contradicted} contradicted, ${unproven} unproven, ${omitted} omitted -> "${view.terminalText(sourceName(dir, outFile))}"`);
  } else {
    process.stdout.write(output);
  }
  if (ci) {
    const failures = view.verifyFailures(report);
    for (const line of failures) process.stderr.write(`mirofy verify: --ci: ${line}${NEWLINE}`);
    process.exitCode = failures.length ? 1 : 0;
  }
}

async function commandMcp(argv) {
  const flags = { model: path.join(process.cwd(), 'scan', 'model.json'),
    graph: path.join(process.cwd(), 'scan', 'evidence-graph.json') };
  // --allow-network is the one flag without a value: the registry read `gate` may do for an agent.
  let allowNetwork = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--allow-network') { allowNetwork = true; continue; }
    if (argv[i].startsWith('--')) { flags[argv[i].slice(2)] = argv[i + 1]; i += 1; }
  }

  const modelPath = path.resolve(flags.model);
  if (!fs.existsSync(modelPath)) {
    process.stderr.write(`mirofy mcp: no system model at ${modelPath}.${String.fromCharCode(10)}`
      + 'Run: mirofy map . out.html --out ./scan' + String.fromCharCode(10));
    process.exit(2);
  }

  const { handleLine, MCP_MAX_IMPACT_FILES } = await import(bundledModule('mcp/src/server.mjs'));
  const { commitsForRepo } = await import(bundledModule('explain/src/git-log.mjs'));
  const { hotspotsForRepository } = await import(bundledModule('explain/src/hotspots-repo.mjs'));
  const { impactForRepository } = await import(bundledModule('explain/src/impact-repo.mjs'));
  // One import site for every module loaded by path here, now and for pages later: each such site is
  // a computed specifier the scan of this repository records as a gap.
  const bundled = (rels) => Promise.all(rels.map((rel) => import(bundledModule(rel))));
  const [{ lanesForRepository }, { receiptForRepository }, { autorunForRepository }, { smell }, { gateForRepository }] = await bundled(
    ['lanes-repo', 'receipt-repo', 'autorun-repo', 'scent-repo', 'gate-repo'].map((name) => `explain/src/${name}.mjs`));
  const graphPath = path.resolve(flags.graph);

  // `assert` and `timeline` need more than the model: rules to check, and a
  // repository to read history from. Both are supplied HERE rather than read
  // inside the server, so the protocol layer stays a pure function of
  // (message, context) and the tests keep driving it without a filesystem.
  const rulesPath = path.resolve(flags.rules ?? path.join(process.cwd(), 'architecture-rules.json'));
  let rules = null;
  let acknowledgedGaps = [];
  if (fs.existsSync(rulesPath)) {
    try {
      const ruleFile = JSON.parse(fs.readFileSync(rulesPath, 'utf8'));
      rules = ruleFile.rules ?? ruleFile;
      acknowledgedGaps = ruleFile.acknowledgedGaps ?? [];
    } catch (error) {
      // A malformed rule file must not take the whole server down: every other
      // tool still works, and `assert` will say it has no rules.
      process.stderr.write(`mirofy mcp: could not read ${rulesPath}: ${error.message}`
        + `${String.fromCharCode(10)}`);
    }
  }

  let files = null;
  try { files = (await import(bundledModule('explain/src/git-history.mjs'))).filesOfState(process.cwd(), { worktree: true }); } catch { files = null; }

  // A lanes report, and what drew it: the page needs the base architecture and the lanes as given.
  /** @type {WeakMap<object, {analysed: any, given: string[]}>} */
  const lanesDrawn = new WeakMap();
  /**
   * The page of a lanes, lanes_plan, receipt or autorun answer, built as
   * --format html builds it (English, light), or null. Never writes to stdout,
   * the protocol channel; a render that fails throws, and the answer goes
   * without a page.
   *
   * @param {string} tool
   * @param {{report?: any, receipt?: any, warnings?: string[]}} value
   */
  async function pageFor(tool, value) {
    // bundledModule and rendererPath end the process when something is missing; a broken install
    // must cost the page, never the session. So what the page needs is looked for first.
    const needs = { receipt: ['explain/src/repo-delta.mjs', 'layout/src/document.mjs'],
      lanes: ['explain/src/lanes-map.mjs', 'layout/src/document.mjs'] }[tool === 'lanes_plan' ? 'lanes' : tool] ?? [];
    const missing = needs.filter((rel) => !stepCandidates(rel).some((candidate) => fs.existsSync(candidate)));
    if (needs.length && !TYPES.has('architecture')) missing.push('the architecture renderer');
    if (missing.length) {
      process.stderr.write(`mirofy mcp: no ${tool} page: this build is missing ${missing.join(', ')}.${String.fromCharCode(10)}`);
      return null;
    }
    try {
      return await drawPage(tool, value);
    } catch (error) {
      // The answer goes without a page; the reason goes to stderr, never to stdout.
      process.stderr.write(`mirofy mcp: no ${tool} page: ${String(error?.message ?? error).split(String.fromCharCode(10))[0]}${String.fromCharCode(10)}`);
      return null;
    }
  }

  /** @param {string} tool @param {{report?: any, receipt?: any, warnings?: string[]}} value */
  async function drawPage(tool, value) {
    const target = process.cwd();
    const flags = { lang: 'en', theme: 'light' };
    if (tool === 'autorun') return buildAutorunPage({ report: value.report, flags, target });
    if (tool === 'receipt') {
      const [{ selectDrawn, deltaChanged }, { viewToDocument, safeId }] = await bundled(['explain/src/repo-delta.mjs', 'layout/src/document.mjs']);
      return buildReceiptPage({ receipt: value.receipt, flags, target, selectDrawn, deltaChanged, viewToDocument, safeId });
    }
    if (tool === 'lanes' || tool === 'lanes_plan') {
      const held = lanesDrawn.get(value.report);
      return held ? buildLanesPage({ analysed: held.analysed, given: held.given, flags, target }) : null;
    }
    return null;
  }

  const context = {
    model: JSON.parse(fs.readFileSync(modelPath, 'utf8')),
    graph: fs.existsSync(graphPath) ? JSON.parse(fs.readFileSync(graphPath, 'utf8')) : null,
    serverInfo: { name: 'mirofy', version: VERSION },
    rules,
    acknowledgedGaps,
    commitsFor: commitsForRepo(process.cwd()),
    // Read on demand, never at startup: it scans the code and reads the
    // history, and a session that never asks should not pay for either.
    hotspotsFor: async ({ since, maxCommits }) => (await hotspotsForRepository(process.cwd(), { since, maxCommits })).report,
    impactFor: async (options) => (await impactForRepository(process.cwd(), options)).report,
    lanesFor: async (options) => {
      const analysed = await lanesForRepository(process.cwd(), { ...options, prove: null });
      // Kept for the page, which draws the base architecture the report alone does not carry.
      lanesDrawn.set(analysed.report, { analysed, given: options.refs ?? (options.scopes ?? []).map((scope) => scope.name) });
      return analysed;
    },
    // Never Proof: a command an agent sends is not one the user typed. Bounded as
    // change_impact is, and naming the repository for a range as `mirofy receipt` does,
    // so the same change gives the same receipt from both.
    receiptFor: async (options) => receiptForRepository(process.cwd(), {
      ...options, prove: null, maxFiles: MCP_MAX_IMPACT_FILES,
      repository: options.range ? await originWithoutCredentials(process.cwd()).catch(() => null) : null,
    }),
    // Read on demand: it opens the repository's files and asks git who wrote each line. Nothing is run.
    autorunFor: () => autorunForRepository(process.cwd()),
    // One verdict, as `mirofy gate` gives it. The server checked every path is inside where it stands;
    // the registry is read only when the user started the server with --allow-network.
    gateFor: ({ directory, policy, registry, ...options }) => gateForRepository(path.resolve(process.cwd(), directory ?? '.'), {
      ...options, policyPath: policy, registry: allowNetwork && registry === true,
    }),
    allowNetwork,
    // The marks reverts left, read on demand with the server's clock; nothing is written.
    scentFor: (paths, { spread }) => smell(process.cwd(), paths, { spread }),
    // The repository's file list, read once: `check_claims` needs it to say a service is absent.
    files,
    // The page a host that supports MCP Apps shows, from the same builders as --format html.
    pageFor,
    // What `initialize` learns about a 2024-11-05 client, for the life of this process.
    session: {},
  };
  if (!context.graph) {
    process.stderr.write('mirofy mcp: no evidence graph beside the model; answers will report '
      + `completeness they cannot verify.${String.fromCharCode(10)}`);
  }

  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  const write = (response) => {
    if (response !== null) process.stdout.write(`${JSON.stringify(response)}${String.fromCharCode(10)}`);
  };
  // Answers still in flight when stdin closes. `hotspots` answers
  // asynchronously, and exiting on close would drop its reply on the floor.
  const pending = new Set();
  rl.on('line', (line) => {
    let response;
    try {
      response = handleLine(line, context);
    } catch (error) {
      // A throw would kill the session and the client would see a closed pipe
      // with no explanation. Report it and keep serving.
      response = { jsonrpc: '2.0', id: null,
        error: { code: -32603, message: `mirofy mcp: ${error.message ?? error}` } };
    }
    if (response && typeof response.then === 'function') {
      const settled = response.then(write, (error) => write({ jsonrpc: '2.0', id: null,
        error: { code: -32603, message: `mirofy mcp: ${error?.message ?? error}` } }))
        .finally(() => pending.delete(settled));
      pending.add(settled);
      return;
    }
    write(response);
  });
  // Exit only once stdout has flushed: pipe writes are asynchronous on macOS,
  // and exiting right after the last write dropped the last answer.
  rl.on('close', () => {
    Promise.all([...pending]).then(() => process.stdout.write('', () => process.exit(0)));
  });
  await new Promise(() => {});
}

function commandCheck(args) {
  const [html] = args;
  if (!html) fail(usage());
  const result = runNode([path.join(skillRoot, 'scripts/check-render-output.mjs'), html]);
  if (result.status !== 0) exitFrom(result);
}

async function commandVisualCheck(args) {
  const json = args.includes('--json');
  const knownOptions = new Set(['--json']);
  const unknown = args.filter((arg) => arg.startsWith('--') && !knownOptions.has(arg));
  if (unknown.length) fail(`Unknown visual-check option "${unknown[0]}".`, 1);
  const positional = args.filter((arg) => !knownOptions.has(arg));
  if (positional.length !== 1) fail(usage(), 1);

  let runVisualCheck;
  try {
    ({ runVisualCheck } = await import('./visual-check.mjs'));
  } catch (error) {
    fail(`Could not load visual-check: ${error.message}`, 1);
  }

  let result;
  try {
    result = await runVisualCheck({ artifactPath: positional[0] });
  } catch (error) {
    if (json) {
      console.log(JSON.stringify({
        schemaVersion: 1,
        ok: false,
        command: 'visual-check',
        status: 'fail',
        visualReview: 'pending',
        artifact: { path: path.resolve(positional[0]) },
        error: error.message,
      }, null, 2));
    } else {
      console.error(`visual-check failed: ${error.message}`);
    }
    process.exitCode = 1;
    return;
  }

  if (json) {
    console.log(JSON.stringify(result.receipt, null, 2));
  } else {
    console.log(`visual-check ${result.receipt.status}: ${result.receipt.artifact.path}`);
    console.log(`containment ${result.receipt.containment.status}; captures ${result.receipt.captures.status}; visual review pending`);
    console.log(`receipt ${path.join(path.dirname(result.receipt.artifact.path), result.receipt.sidecars.receipt)}`);
    if (result.receipt.captures.contactSheet) {
      console.log(`contact sheet ${path.join(path.dirname(result.receipt.artifact.path), result.receipt.captures.contactSheet)}`);
    }
    if (result.receipt.error) console.error(result.receipt.error);
  }
  process.exitCode = result.exitCode;
}

/**
 * Write a starter document you can edit, rather than a blank file.
 *
 * The gap this closes is the first five minutes. `demo` produces a finished
 * artifact, which shows what the tool does and teaches nothing about the
 * document behind it; `examples` lists files inside an installed package that
 * a reader then has to go and find. Neither leaves you with something of your
 * own to change.
 *
 * The starter is deliberately SMALL -- a handful of objects, per type, from
 * renderers/shared/diagram-starters.mjs --
 * because a first document you can hold in your head is worth more than one
 * that shows off every key. Every optional key is left out: an absent key is
 * correct and an empty one is rejected, and a starter full of empty strings
 * teaches the opposite.
 */
async function commandInit(argv) {
  const positionals = argv.filter((arg) => !arg.startsWith('--'));
  // `init <type> [file]`. A lone argument that is not a type but looks like a
  // path (`init my.json`) is still a file, as it always was; anything else that
  // is not a type is a mistake worth naming, not a quiet architecture document.
  const looksLikePath = (arg) => /[\\/]/.test(arg) || path.extname(arg) !== '';
  let type = 'architecture';
  let explicit;
  if (positionals.length > 0 && TYPES.has(positionals[0])) {
    [type, explicit] = positionals;
  } else if (positionals.length === 1 && looksLikePath(positionals[0])) {
    [explicit] = positionals;
  } else if (positionals.length > 0) {
    fail(`Unknown diagram type "${positionals[0]}". Valid types: ${DIAGRAM_TYPES.join(', ')}.`);
  }
  const target = path.resolve(explicit ?? `${type}.json`);

  if (fs.existsSync(target)) {
    fail(`${target} already exists. Name a different file, or delete that one.`);
  }

  // Loaded here, not at the top: a partial install must still answer `doctor`.
  const { starterDocument } = await import('../renderers/shared/diagram-starters.mjs');
  const document = starterDocument(type);
  if (!document) fail(`No starter document exists for ${type} yet.`);

  fs.writeFileSync(target, `${JSON.stringify(document, null, 2)}${String.fromCharCode(10)}`);
  const shown = path.relative(process.cwd(), target) || target;
  console.log(`Wrote ${shown}`);
  console.log('');
  console.log('Edit it, then:');
  console.log(`  mirofy validate ${type} ${shown}     # says what is wrong, and how to fix it`);
  console.log(`  mirofy render ${type} ${shown}       # one HTML file you can open`);
}

function commandExamples() {
  const result = runNode([path.join(skillRoot, 'scripts/render-examples.mjs')], { cwd: skillRoot });
  if (result.status !== 0) exitFrom(result);
}

async function commandDoctor() {
  const checks = [];
  const nodeMajor = Number.parseInt(process.versions.node.split('.')[0], 10);
  checks.push({
    label: `Node.js v${process.versions.node} (requires >=18)`,
    ok: nodeMajor >= 18,
    missing: 0,
    failureLabel: 'unsupported',
  });

  const template = path.join(skillRoot, 'assets/template.html');
  checks.push({
    label: 'Core template',
    ok: fs.existsSync(template),
    missing: fs.existsSync(template) ? 0 : 1,
  });

  const examplesRenderer = path.join(skillRoot, 'scripts/render-examples.mjs');
  checks.push({
    label: 'Example renderer',
    ok: fs.existsSync(examplesRenderer),
    missing: fs.existsSync(examplesRenderer) ? 0 : 1,
  });

  const previewRuntime = path.join(skillRoot, 'bin/preview.mjs');
  checks.push({
    label: 'Live preview runtime',
    ok: fs.existsSync(previewRuntime),
    missing: fs.existsSync(previewRuntime) ? 0 : 1,
  });

  checks.push({
    label: 'Diagram type registry',
    ok: registry !== null,
    missing: registry === null ? 1 : 0,
  });

  const visualCheckRuntime = path.join(skillRoot, 'bin/visual-check.mjs');
  checks.push({
    label: 'Visual-check runtime',
    ok: fs.existsSync(visualCheckRuntime),
    missing: fs.existsSync(visualCheckRuntime) ? 0 : 1,
  });

  const outputPathRuntime = path.join(skillRoot, 'renderers/shared/output-path.mjs');
  checks.push({
    label: 'Output path safety runtime',
    ok: fs.existsSync(outputPathRuntime),
    missing: fs.existsSync(outputPathRuntime) ? 0 : 1,
  });

  const scenarioGuide = path.join(skillRoot, 'recipes/scenarios.mjs');
  checks.push({
    label: 'Scenario recipe guide',
    ok: fs.existsSync(scenarioGuide),
    missing: fs.existsSync(scenarioGuide) ? 0 : 1,
  });

  const authoringReferences = [
    path.join(skillRoot, 'references', 'authoring-contract.md'),
    path.join(skillRoot, 'references', 'viewer-runtime.md'),
    path.join(skillRoot, 'references', 'delivery-contract.md'),
  ];
  const authoringReferencesMissing = authoringReferences.filter((file) => !fs.existsSync(file)).length;
  checks.push({
    label: 'Progressive authoring references',
    ok: authoringReferencesMissing === 0,
    missing: authoringReferencesMissing,
  });

  const compareRuntime = path.join(skillRoot, 'delta/architecture-delta.mjs');
  const compareFixtures = [
    path.join(skillRoot, 'examples/checkout-platform.base.architecture.json'),
    path.join(skillRoot, 'examples/checkout-platform.head.architecture.json'),
  ];
  const compareMissing = [compareRuntime, ...compareFixtures].filter((file) => !fs.existsSync(file)).length;
  checks.push({
    label: 'Architecture compare runtime and proof fixtures',
    ok: compareMissing === 0,
    missing: compareMissing,
  });

  const validators = path.join(skillRoot, 'renderers/shared/generated-validators.mjs');
  const validatorsExist = fs.existsSync(validators);
  let validatorsValid = false;
  if (validatorsExist) {
    try {
      const module = await import(`${pathToFileURL(validators).href}?doctor=${Date.now()}`);
      validatorsValid = [...TYPES].every((type) => typeof module[type] === 'function');
    } catch {
      validatorsValid = false;
    }
  }
  checks.push({
    label: 'Standalone schema validators',
    ok: validatorsValid,
    missing: validatorsExist ? 0 : 1,
    invalid: validatorsExist && !validatorsValid ? 1 : 0,
    failureLabel: validatorsExist ? 'invalid' : 'missing',
  });

  for (const type of TYPES) {
    const entry = diagramType(type);
    const required = [
      path.join(skillRoot, entry.renderer),
      path.join(skillRoot, entry.schema),
      path.join(skillRoot, 'examples', entry.example),
    ];
    const missing = required.filter((file) => !fs.existsSync(file)).length;
    checks.push({
      label: `${type} renderer, schema, and example`,
      ok: missing === 0,
      missing,
    });
  }

  console.log('Mirofy doctor\n');
  for (const check of checks) {
    console.log(`[${check.ok ? 'ok' : (check.failureLabel || 'missing')}] ${check.label}`);
  }

  const nodeFailed = checks[0].ok ? 0 : 1;
  const missingFiles = checks.reduce((count, check) => count + check.missing, 0);
  const invalidRuntime = checks.reduce((count, check) => count + (check.invalid || 0), 0);
  if (nodeFailed === 0 && missingFiles === 0 && invalidRuntime === 0) {
    console.log('\nMirofy is ready.');
    return;
  }

  const problems = [];
  if (nodeFailed) problems.push('Node.js 18 or newer is required');
  if (missingFiles) problems.push(`${missingFiles} required file${missingFiles === 1 ? '' : 's'} missing`);
  if (invalidRuntime) problems.push(`${invalidRuntime} runtime check${invalidRuntime === 1 ? '' : 's'} failed`);
  console.error(`\nMirofy is not ready: ${problems.join('; ')}.`);
  process.exitCode = 1;
}

async function commandGuide(args) {
  let lang;
  let json = false;
  const queryParts = [];

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--json') {
      json = true;
    } else if (arg === '--lang') {
      const value = args[index + 1];
      if (value !== 'en' && value !== 'zh') fail('--lang must be "en" or "zh".');
      lang = value;
      index += 1;
    } else if (arg.startsWith('--lang=')) {
      const value = arg.slice('--lang='.length);
      if (value !== 'en' && value !== 'zh') fail('--lang must be "en" or "zh".');
      lang = value;
    } else if (arg.startsWith('--')) {
      fail(`Unknown guide option "${arg}".`);
    } else {
      queryParts.push(arg);
    }
  }

  const guidePath = path.join(skillRoot, 'recipes/scenarios.mjs');
  let guide;
  try {
    guide = await import(pathToFileURL(guidePath).href);
  } catch (error) {
    fail(`Could not load the scenario recipe guide: ${error.message}`, 1);
  }

  const query = queryParts.join(' ').trim();
  if (!query) {
    const selectedLang = lang || 'en';
    if (json) {
      console.log(JSON.stringify({
        ok: true,
        mode: 'list',
        lang: selectedLang,
        recipes: guide.listScenarioRecipes(selectedLang),
      }, null, 2));
    } else {
      console.log(guide.formatScenarioList(selectedLang));
    }
    return;
  }

  const result = guide.recommendScenario(query, lang ? { lang } : {});
  console.log(json ? JSON.stringify(result, null, 2) : guide.formatScenarioRecommendation(result));
}

async function commandBrands(args) {
  const json = args.includes('--json');
  const unknown = args.filter((arg) => arg.startsWith('--') && arg !== '--json');
  if (unknown.length) fail(`Unknown brands option "${unknown[0]}".`);
  const positional = args.filter((arg) => arg !== '--json');
  if (positional[0] === 'capture') {
    if (positional.length !== 2) fail('Usage: mirofy brands capture <url> [--json]');
    const { captureBrandReference } = await import('../renderers/shared/brand-marks.mjs');
    let capture;
    try {
      capture = await captureBrandReference(positional[1]);
    } catch (error) {
      fail(error.message);
    }
    const result = {
      schemaVersion: 1,
      ok: true,
      command: 'brands capture',
      brand: capture.brand,
      evidence: {
        status: capture.resolved.status,
        source: capture.resolved.sourceUrl,
        ...(capture.resolved.sha256 ? { sha256: capture.resolved.sha256 } : {}),
        ...(capture.resolved.contentType ? { contentType: capture.resolved.contentType } : {}),
      },
    };
    console.log(json ? JSON.stringify(result, null, 2) : JSON.stringify(result.brand));
    return;
  }
  const query = positional.join(' ').trim();
  const { listBrandMarks } = await import('../renderers/shared/brand-marks.mjs');
  const marks = listBrandMarks(query);
  if (json) {
    console.log(JSON.stringify({
      schemaVersion: 1,
      ok: true,
      command: 'brands',
      query,
      count: marks.length,
      marks,
      fallback: 'Run "mirofy brands capture <url> --json", then use the returned digest-pinned brand value.',
    }, null, 2));
    return;
  }
  if (!marks.length) {
    console.log(`No built-in brand matched "${query}". Run "mirofy brands capture <url> --json", then use the returned digest-pinned brand value.`);
    return;
  }
  const grouped = Map.groupBy
    ? Map.groupBy(marks, (mark) => mark.category)
    : marks.reduce((map, mark) => map.set(mark.category, [...(map.get(mark.category) || []), mark]), new Map());
  for (const [category, entries] of grouped) {
    console.log(`${category}: ${entries.map((mark) => mark.id).join(', ')}`);
  }
}

function commandDemo(args) {
  if (args.length > 1) fail(usage());

  const outputDirectory = path.resolve(args[0] || process.cwd());
  const output = path.join(outputDirectory, 'mirofy-demo.html');
  const input = path.join(skillRoot, 'examples/web-app.architecture.json');

  try {
    fs.mkdirSync(outputDirectory, { recursive: true });
  } catch (error) {
    fail(`Could not create demo directory "${outputDirectory}": ${error.message}`, 1);
  }

  const result = runNode([rendererPath('architecture'), input, output]);
  if (result.status !== 0) exitFrom(result);

  console.log(`\nDemo ready: ${output}`);
  console.log('Next: open the HTML in your browser, then render your own diagram:');
  console.log(`  ${SELF} render architecture <input.json> <output.html>`);
}

async function commandValidate(args) {
  const qualityArgs = extractQualityArgs(args);
  const repoArgs = extractRepoRootArgs(qualityArgs.rest);
  args = repoArgs.rest;
  const quality = qualityArgs.quality;
  const repoRoot = repoArgs.repoRoot;
  const json = args.includes('--json');
  const layoutJson = args.includes('--layout-json');
  const rest = args.filter((arg) => arg !== '--json' && arg !== '--layout-json');
  const [type, input] = rest;
  if (!type || !input) fail(usage());
  await assertEvidenceType(type, repoRoot);
  const renderer = rendererPath(type);

  if (layoutJson) {
    if (type !== 'architecture') {
      fail('--layout-json is currently supported for architecture diagrams only.');
    }
    const result = runNode([renderer, input, '/dev/null', '--layout-json'], {
      stdio: 'pipe',
      env: rendererEnv(quality, repoRoot, true),
    });
    if (result.status !== 0) {
      const failure = rendererFailure(result);
      reportValidateFailure({
        json,
        stage: failure.diagnostics.some((entry) => entry.code.startsWith('input/')) ? 'input' : 'render',
        type,
        input: path.resolve(input),
        error: failure.error,
        diagnostics: failure.diagnostics,
        status: result.status ?? 1,
      });
      return;
    }
    process.stdout.write(result.stdout);
    return;
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-validate-'));
  const out = path.join(tmp, `${type}.html`);
  let exitCode = 0;

  try {
    const render = runNode([renderer, input, out], {
      stdio: 'pipe',
      env: rendererEnv(quality, repoRoot, true),
    });
    if (render.status !== 0) {
      const failure = rendererFailure(render);
      reportValidateFailure({
        json,
        stage: failure.diagnostics.some((entry) => entry.code.startsWith('input/')) ? 'input' : 'render',
        type,
        input: path.resolve(input),
        error: failure.error,
        diagnostics: failure.diagnostics,
        status: render.status ?? 1,
      });
      exitCode = render.status ?? 1;
    } else {
      const check = runNode([path.join(skillRoot, 'scripts/check-render-output.mjs'), out], { stdio: 'pipe' });
      if (check.status !== 0) {
        let checker;
        try {
          checker = JSON.parse(check.stdout);
          checker.file = path.resolve(input);
        } catch {
          checker = { ok: false, diagnostic: 'Artifact checker failed without a parseable receipt.' };
        }
        reportValidateFailure({
          json,
          stage: 'check',
          type,
          input: path.resolve(input),
          error: 'Final artifact check failed.',
          diagnostics: checkerDiagnostics(checker),
          checker,
          status: check.status ?? 1,
        });
        exitCode = check.status ?? 1;
      } else {
        const result = JSON.parse(check.stdout);
        const engineeringProfile = engineeringProfileFromArtifact(fs.readFileSync(out));
        if (json) {
          console.log(JSON.stringify({
            schemaVersion: 1,
            ok: true,
            command: 'validate',
            type,
            input: path.resolve(input),
            checks: result.checks,
            composition: result.composition,
            ...(engineeringProfile ? { engineeringProfile } : {}),
          }, null, 2));
        } else {
          const engineering = engineeringProfile
            ? `; engineering ${engineeringProfile}: pass`
            : '';
          console.log(`ok ${type} ${path.resolve(input)} (${result.checks.length} artifact checks; composition ${result.composition.profile}: ${result.composition.summary.errors} errors, ${result.composition.summary.warnings} warnings${engineering})`);
        }
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  if (exitCode !== 0) process.exitCode = exitCode;
}

const [command, ...args] = process.argv.slice(2);

async function commandImport(argv) {
  const json = argv.includes('--json');
  const positional = argv.filter((value) => !value.startsWith('--'));
  const [format, input, output] = positional;
  if (!['mermaid', 'trace'].includes(format) || !input) {
    fail('Usage: mirofy import mermaid <input.mmd> [output.json] [--json]\n'
      + '       mirofy import trace <trace.json> [output.json] [--json]   (OpenTelemetry or Jaeger JSON -> waterfall)');
  }
  let text;
  try {
    text = fs.readFileSync(input, 'utf8');
  } catch (error) {
    fail(`import: could not read ${JSON.stringify(input)}: ${error.message}`);
  }

  let result;
  try {
    // One import site for both readers: each dynamic import is a place the
    // self-scan cannot follow, and records a gap of its own.
    const reader = await import(bundledModule(format === 'trace' ? 'import/src/trace.mjs' : 'import/src/mermaid.mjs'));
    result = format === 'trace' ? reader.importTrace(text) : reader.importMermaid(text);
  } catch (error) {
    fail(error.message);
  }

  // A trace export is itself `.json`, so `<stem>.json` would be the input:
  // a trace is written beside it as `<stem>.waterfall.json`. Whatever the
  // format, an output that resolves to the input is refused -- an importer
  // that overwrites the only copy of what it read has destroyed its evidence.
  const stem = input.replace(/\.[^./\\]+$/, '');
  const outPath = output || (format === 'trace' ? `${stem}.waterfall.json` : `${stem}.json`);
  // By file identity, not by spelling: a hard link, a symbolic link or a
  // case-folded name is the input under another name, and writing through it
  // overwrites the input just the same.
  const { resolveOutputPath } = await import('../renderers/shared/output-path.mjs');
  try {
    resolveOutputPath({ requestedOutput: outPath, inputPaths: [input], inputDescription: 'the import input' });
  } catch (error) {
    if (error?.mirofyDiagnostics?.[0]?.code === 'output/input-alias' || /must not replace/.test(error?.message ?? '')) {
      fail(`import: the output ${JSON.stringify(outPath)} is the input file; name a different output path so the ${format === 'trace' ? 'trace' : 'Mermaid source'} is not overwritten`);
    }
    fail(`import: ${error.message}`);
  }
  fs.writeFileSync(outPath, `${JSON.stringify(result.document, null, 2)}
`);

  if (json) {
    process.stdout.write(`${JSON.stringify({
      schemaVersion: 1,
      ok: true,
      command: 'import',
      format,
      diagramType: result.diagramType,
      output: path.resolve(outPath),
      gaps: result.gaps,
    }, null, 2)}
`);
    return;
  }

  console.log(`import: ${input} -> ${outPath} (${result.diagramType})`);
  // Gaps are reported, never swallowed: the person who pasted the Mermaid is
  // the only one who can tell whether what was skipped mattered.
  if (result.gaps.length) {
    // A Mermaid gap names a line; a trace gap names a JSON pointer.
    console.log(`import: ${result.gaps.length} ${format === 'trace' ? 'thing(s)' : 'line(s)'} not carried across:`);
    for (const gap of result.gaps) console.log(`  ${gap.path !== undefined ? gap.path : `line ${gap.line}`}: ${gap.text}`);
  } else {
    console.log(`import: every ${format === 'trace' ? 'field' : 'line'} was carried across`);
  }
}

async function commandRepair(argv) {
  const json = argv.includes('--json');
  const safe = argv.includes('--safe');
  const positional = argv.filter((value) => !value.startsWith('--'));
  const [type, input, output] = positional;
  if (!TYPES.has(type) || !input) {
    fail('Usage: mirofy repair <type> <input.json> [output.json] --safe [--json]');
  }
  if (!safe) {
    fail('repair: pass --safe. Repair rewrites authored coordinates, and that takes an explicit word.');
  }

  let document;
  try {
    document = JSON.parse(fs.readFileSync(input, 'utf8'));
  } catch (error) {
    fail(`repair: could not read ${JSON.stringify(input)}: ${error.message}`);
  }

  const { repairDocument } = await import(bundledModule('layout/src/repair.mjs'));
  // What was already wrong, before repair touched anything. Without this the
  // report cannot tell a problem repair FAILED to fix from one it CAUSED --
  // and widening a component to fit its label really can change which side an
  // edge leaves from.
  const before = await validateDocumentQuietly(type, input);

  const { document: repaired, receipt } = repairDocument(document, { safe: true, diagramType: type });

  const outPath = output || input;
  fs.writeFileSync(outPath, `${JSON.stringify(repaired, null, 2)}
`);

  if (json) {
    process.stdout.write(`${JSON.stringify({
      schemaVersion: 1,
      ok: receipt.unsatisfiable.length === 0,
      command: 'repair',
      type,
      output: path.resolve(outPath),
      receipt,
    }, null, 2)}
`);
    return;
  }

  console.log(`repair: ${input} -> ${outPath}`);
  if (receipt.nothingToRepair) {
    // Distinct from "nothing needed fixing". This type offers repair no lever
    // at all, and reporting a clean run over a document it never touched would
    // be a claim it has not earned.
    console.log(`repair: nothing to repair in a ${type} document -- ${receipt.nothingToRepair}`);
  } else if (!receipt.moves.length) {
    console.log('repair: nothing needed moving');
  } else {
    console.log(`repair: ${receipt.moves.length} component(s) nudged, ${receipt.passes} pass(es):`);
    for (const move of receipt.moves) {
      console.log(`  ${move.id}: [${move.from}] -> [${move.to}] (${move.distance}px) -- ${move.reason}`);
    }
  }
  // Reported, never swallowed: a repair that silently leaves problems behind
  // is worse than one that refuses, because the next run looks clean.
  if (receipt.unsatisfiable.length) {
    console.log(`repair: ${receipt.unsatisfiable.length} overlap(s) a displacement-only repair cannot fix:`);
    for (const entry of receipt.unsatisfiable) console.log(`  ${entry.a} / ${entry.b}: ${entry.reason}`);
  }

  // Then re-validate against the REAL validator, not repair's own model of
  // the world. Repair moves boxes; moving a box changes edge geometry, and a
  // routing rule can fail on a document whose overlaps are now perfect.
  // Saying so is the difference between "I fixed it" and "I fixed what I can
  // fix, and here is what is left".
  const residual = await validateDocumentQuietly(type, outPath);
  const known = new Set(before);
  const introduced = residual.filter((line) => !known.has(line));
  const outstanding = residual.filter((line) => known.has(line));

  if (!residual.length) {
    console.log('repair: the document now validates');
  } else {
    if (outstanding.length) {
      console.log(`repair: ${outstanding.length} problem(s) outside repair's reach:`);
      for (const line of outstanding.slice(0, 6)) console.log(`  ${line}`);
      if (outstanding.length > 6) console.log(`  ... and ${outstanding.length - 6} more`);
    }
    if (introduced.length) {
      // The loudest thing this command can say. A repair that trades one
      // failure class for another while reporting success is worse than one
      // that refuses, and only a before/after comparison can tell them apart.
      console.log(`repair: ${introduced.length} problem(s) INTRODUCED by this repair:`);
      for (const line of introduced.slice(0, 6)) console.log(`  ${line}`);
      console.log('repair: widening a component changes its geometry, and an edge can leave a '
        + 'different side as a result. Review these before keeping the result.');
    }
  }
  if (before.length && residual.length > before.length) {
    console.log(`repair: this document had ${before.length} problem(s) and now has ${residual.length}. `
      + 'That is worse, not better.');
  }
}

/**
 * Run the layout validator and return its problem lines, without exiting.
 * Repair reports what it could not reach; it does not fail on it.
 */
async function validateDocumentQuietly(type, filePath) {
  const result = spawnSync(process.execPath, [
    path.join(skillRoot, 'bin/mirofy.mjs'), 'validate', type, filePath, '--json',
  ], { encoding: 'utf8' });
  try {
    const receipt = JSON.parse(result.stdout);
    if (receipt.ok) return [];
    return String(receipt.error || '').split(String.fromCharCode(10)).filter((line) => line.trim().startsWith('-'));
  } catch {
    return [];
  }
}

// `mirofy map [dir]` -- the README's first sentence, as one command.
//
// scan -> model -> compile -> layout -> render, in the directory you point it
// at. Each step already runs standalone; this exists because asking a newcomer
// to run five commands with a --from-graph flag in the middle is asking them
// to not bother.
//
// The pipeline lives in two places for one reason: packages/core/pipeline is
// the copy that ships (see scripts/build-pipeline.mjs), and packages/<name> is
// the source of truth used from a checkout, where it wins (stepCandidates); if
// neither is, that is said plainly rather than surfaced as a missing file.
/**
 * A module this package reaches for outside its own tree, wherever it is.
 *
 * Three commands did this with a bare `../../<package>/src/x.mjs`, which is
 * right in a checkout and resolves to node_modules/<package>/ once installed
 * -- so `import`, `repair` and the static SVG export were dead in every
 * published version, exactly as `check` and `examples` were. The publish
 * guard walks the advertised commands now and caught the first of them.
 *
 * @param {string} relative e.g. `import/src/mermaid.mjs`
 */
function bundledModule(relative) {
  for (const candidate of stepCandidates(relative)) {
    if (fs.existsSync(candidate)) return pathToFileURL(candidate).href;
  }
  fail(`This build is missing ${relative}. Reinstall mirofy-cli, or run from a checkout.`);
  return relative;
}

/**
 * Where `packages/<pkg>/...` may live, in the order to try.
 *
 * In a checkout the workspace package wins. packages/core/pipeline/ is a
 * git-ignored copy made for publishing, and nothing rebuilds it when the
 * sources move: one that predated the Ruby and PHP adapters made `map` read 0
 * of 282 files in both languages, under a banner -- printed by the live core
 * -- saying they were supported. Preferring the sources is simpler and more
 * correct than a freshness check, which would have to hash every file of
 * nine packages on each run to be sure. A checkout is recognised by the
 * sibling's package.json naming it `@mirofy/<pkg>`: installed, the sibling of
 * this package is node_modules/<pkg>, which is somebody else's code that
 * merely shares the name, so it is never tried there.
 *
 * @param {string} relative e.g. `scanner/bin/scan.mjs`
 */
function stepCandidates(relative) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const pkg = relative.split('/')[0];
  const workspace = path.join(here, '..', '..', relative);
  const bundled = path.join(here, '..', 'pipeline', relative);
  let checkout = false;
  try {
    checkout = JSON.parse(fs.readFileSync(path.join(here, '..', '..', pkg, 'package.json'), 'utf8')).name
      === `@mirofy/${pkg}`;
  } catch {
    checkout = false;
  }
  return checkout ? [workspace, bundled] : [bundled];
}

function pipelineStep(name) {
  for (const candidate of stepCandidates(name)) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

const NEWLINE = String.fromCharCode(10);

// What the scan could not read, as a sentence, or null when that is not the
// story. The coverage report has always been written and nobody running `map`
// opens it: someone pointed this at a Python repository, got two boxes out of
// 266 files, and had to read the scanner's source to find out why. A diagram of
// 0.8% of a system presented without comment is the overstatement this project
// exists to refuse -- and it is worse inside a 700 KB interactive viewer, which
// looks like a considered answer.
function coverageNote(outDir) {
  const coveragePath = path.join(outDir, 'coverage.md');
  if (!fs.existsSync(coveragePath)) return null;
  const coverage = fs.readFileSync(coveragePath, 'utf8');
  const summary = coverage.match(/Of (\d+) files: (\d+) analysed, \d+ with gaps, (\d+) not analysed/);
  if (!summary) return null;
  const [, total, analysed, unread] = summary.map(Number);
  // Only when the unread part dominates. On a repository this tool does
  // understand, the unread files are READMEs and images, and saying so every
  // run would train people to skip the line that matters.
  if (!total || unread <= analysed) return null;
  const kinds = [...coverage.matchAll(/^\| `([^`]+)` \| (\d+) \|$/gm)]
    .map((row) => `${row[2]} ${row[1]}`).slice(0, 3);
  return [
    `${unread} of ${total} files were not read by any adapter.`,
    kinds.length ? `  Mostly: ${kinds.join(', ')}.` : '',
    '  Mirofy currently reads JavaScript and TypeScript imports, Python imports,',
    '  Go imports, Java imports, Rust imports, Kotlin imports, C and C++ includes,',
    '  C# usings and project references,',
    '  PHP uses and includes, Ruby requires,',
    '  package.json workspaces, Express and Next routes, and docker-compose.',
    '  Nothing else.',
    `  Every unread file is named in ${coveragePath}.`,
  ].filter(Boolean).join(NEWLINE);
}

// `mirofy delta`: the architecture delta between two revisions, drawn.
//
// A new command rather than a `drift --format html`: drift compares two
// evidence graphs someone already has, and answers in facts. This takes two
// REVISIONS, scans each from its own clean checkout, compares the two models
// and draws the result -- a different input and a different answer, and
// folding it into drift would make `drift --base` mean a graph file in one
// format and a git ref in another.
//
// Exit codes: 0 when the delta was written, whatever it found (a delta is
// information, like drift); 2 for a usage error; 1 when a revision could not
// be checked out or scanned, because a delta of a scan that never happened
// would claim "nothing changed", and when the one picture asked for (--format
// html or svg) has nothing to draw, as `map` and `hotspots` refuse a blank
// page; 130 or 143 when an interrupt or termination stopped a step, after the
// checkouts are cleaned up -- the scan did not fail, it was stopped.
const DELTA_FORMATS = ['html', 'svg', 'json', 'markdown'];
const DELTA_FILES = {
  html: 'architecture-delta.html',
  json: 'architecture-delta.json',
  markdown: 'architecture-delta.md',
  'svg-light': 'architecture-delta.light.svg',
  'svg-dark': 'architecture-delta.dark.svg',
};

function parseDeltaArgs(argv) {
  const options = { format: 'html', theme: null, budget: 24, lang: 'en' };
  const takes = new Set(['--base', '--head', '--repo', '--base-scan', '--head-scan', '--out', '--out-dir',
    '--format', '--theme', '--budget', '--lang', '--repo-url', '--title']);
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (!takes.has(flag)) fail(`delta: unknown argument ${flag}.\n\n${usage()}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) fail(`delta: ${flag} needs a value.`);
    options[flag.slice(2).replace(/-([a-z])/g, (_all, letter) => letter.toUpperCase())] = value;
    i += 1;
  }
  const byRef = Boolean(options.base || options.head);
  const byScan = Boolean(options.baseScan || options.headScan);
  if (byRef === byScan) fail('delta: give --base and --head (git revisions), or --base-scan and --head-scan (scan directories).');
  if (byRef && !(options.base && options.head)) fail('delta: --base and --head go together.');
  if (byScan && !(options.baseScan && options.headScan)) fail('delta: --base-scan and --head-scan go together.');
  if (!DELTA_FORMATS.includes(options.format)) fail(`delta: --format must be one of ${DELTA_FORMATS.join(', ')}.`);
  if (options.theme !== null && !['light', 'dark'].includes(options.theme)) fail('delta: --theme must be light or dark.');
  options.budget = Number(options.budget);
  if (!Number.isInteger(options.budget) || options.budget < 2) fail('delta: --budget must be a whole number of at least 2.');
  if (options.out && options.outDir) fail('delta: --out writes one format and --out-dir writes them all; give one.');
  options.byRef = byRef;
  return options;
}

/**
 * A delta that cannot be produced. Thrown rather than exiting on the spot, so
 * the worktrees and the scratch directory are removed on the way out: an exit
 * from inside a try skips its finally.
 */
class DeltaFailure extends Error {
  /** @param {string} message @param {number} [exitCode] */
  constructor(message, exitCode = 1) {
    super(message);
    this.exitCode = exitCode;
  }
}

// What Windows reports for a console process ended by Ctrl-C
// (STATUS_CONTROL_C_EXIT): it has no signals, only this exit status.
const WINDOWS_CTRL_C_EXIT = 0xC000013A;

/**
 * If a child was stopped by a signal rather than failing, a DeltaFailure that
 * says so and exits as the shell expects (128 + the signal number). A Ctrl-C
 * reaches the whole process group, so the scan dies of it first; reporting
 * that as "scanning failed" with exit 1 blamed the repository for the user's
 * keypress.
 *
 * @param {{signal?: NodeJS.Signals | null, status: number | null}} result @param {string} what
 * @param {string} [command] the command named in the message
 */
function deltaInterruption(result, what, command = 'delta') {
  const signal = result.signal ?? (result.status === WINDOWS_CTRL_C_EXIT ? 'SIGINT' : null);
  if (!signal) return null;
  const number = os.constants.signals[signal];
  return new DeltaFailure(`${command}: interrupted (${signal}) while ${what}.`, number ? 128 + number : 1);
}

/** Run one pipeline step; a failure carries the step's own output. */
function deltaStep(rel, args, cwd, what) {
  const script = pipelineStep(rel);
  if (!script) throw new DeltaFailure(`This build has no ${rel.split('/')[0]} step. Run it from a checkout, or reinstall mirofy-cli.`);
  const result = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' });
  const interruption = deltaInterruption(result, what);
  if (interruption) throw interruption;
  if (result.status !== 0) {
    throw new DeltaFailure(`delta: ${what} failed.\n${String(result.stderr || result.stdout || '').trim().slice(0, 2000)}`);
  }
}

/** A scan directory's graph and model, deriving the model when only the graph is there. */
function readDeltaScan(dir, side, scratch) {
  const graphFile = path.join(dir, 'evidence-graph.json');
  if (!fs.existsSync(graphFile)) throw new DeltaFailure(`delta: no evidence graph at ${graphFile} (--${side}-scan).`);
  let modelFile = path.join(dir, 'model.json');
  if (!fs.existsSync(modelFile)) {
    // Derived into the scratch directory: a scan directory the caller handed
    // over is read, never written.
    modelFile = path.join(scratch, `${side}-model.json`);
    deltaStep('model/bin/model.mjs', ['--from-graph', '--graph', graphFile, '--out', modelFile, '--root', dir], dir, `modelling the ${side} scan`);
  }
  const graph = JSON.parse(fs.readFileSync(graphFile, 'utf8'));
  const model = JSON.parse(fs.readFileSync(modelFile, 'utf8'));
  // The revision is the one the scan recorded on its facts, not one supplied
  // alongside it: the citations are pinned to what was actually read.
  const revisions = new Set((graph.facts ?? []).map((fact) => fact.revision).filter(Boolean));
  return {
    model,
    revision: revisions.size === 1 ? [...revisions][0] : null,
    gaps: (graph.gaps ?? []).length,
  };
}

/** Git with hooks off and LFS smudging skipped: a scratch checkout runs nothing. */
const deltaGitEnv = () => ({ ...process.env, GIT_LFS_SKIP_SMUDGE: '1' });

/** Check a revision out into a fresh worktree, scan and model it. */
function scanRevision(repo, ref, side, scratch, live) {
  const git = (...args) => spawnSync('git', ['-c', `core.hooksPath=${os.devNull}`, ...args], { cwd: repo, encoding: 'utf8', env: deltaGitEnv() });
  const sha = git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
  if (sha.status !== 0) throw new DeltaFailure(`delta: ${ref} is not a commit in ${repo} (--${side}).`);
  const revision = sha.stdout.trim();
  // Named after the repository, in both checkouts, so nothing that reads the
  // directory name can tell the two sides apart.
  const checkout = path.join(scratch, side, path.basename(repo) || 'repository');
  fs.mkdirSync(path.dirname(checkout), { recursive: true });
  live.push({ repo, checkout });
  const added = git('worktree', 'add', '--detach', checkout, revision);
  const interruption = deltaInterruption(added, `checking out ${ref}`);
  if (interruption) throw interruption;
  if (added.status !== 0) throw new DeltaFailure(`delta: could not check out ${ref}: ${added.stderr.trim()}`);
  const out = path.join(scratch, `${side}-scan`);
  try {
    deltaStep('scanner/bin/scan.mjs', ['--out', out, '--root', checkout], checkout, `scanning ${ref}`);
    deltaStep('model/bin/model.mjs', ['--from-graph', '--graph', path.join(out, 'evidence-graph.json'),
      '--out', path.join(out, 'model.json'), '--root', checkout], checkout, `modelling ${ref}`);
  } finally {
    removeDeltaWorktree({ repo, checkout });
    live.splice(live.findIndex((entry) => entry.checkout === checkout), 1);
  }
  const scan = readDeltaScan(out, side, scratch);
  return { ...scan, revision };
}

/** Remove a scratch worktree; a failure here is a warning, never the verdict. */
function removeDeltaWorktree({ repo, checkout }) {
  const git = (...args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8', env: deltaGitEnv() });
  const removed = git('worktree', 'remove', '--force', checkout);
  git('worktree', 'prune');
  if (removed.status !== 0 && fs.existsSync(checkout)) {
    console.warn(`delta: could not remove the scratch checkout ${checkout}; "git worktree prune" will clear it once it is deleted.`);
  }
}

/** Remove the scratch directory, retrying past Windows' transient locks. */
function removeDeltaScratch(scratch, command = 'delta') {
  try {
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  } catch (error) {
    console.warn(`${command}: could not remove ${scratch}: ${error.message}`);
  }
}

async function commandDelta(argv) {
  const options = parseDeltaArgs(argv);
  const repo = path.resolve(options.repo ?? '.');
  // Every module is found before anything is created, so a broken install
  // fails with nothing to clean up.
  const modules = Object.fromEntries(['explain/src/repo-delta.mjs', 'explain/src/pr-report.mjs',
    'layout/src/document.mjs', 'viewer/src/tokens/tokens.mjs'].map((rel) => [rel, bundledModule(rel)]));
  // Canonical: macOS hands out /var for /private/var and Windows a RUNNER~1
  // short name, and git reports worktrees by their long, real path.
  const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-delta-')));
  /** @type {Array<{repo: string, checkout: string}>} */
  const live = [];
  const interrupted = (signal) => {
    for (const entry of live.splice(0)) removeDeltaWorktree(entry);
    removeDeltaScratch(scratch);
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', interrupted);
  let failure = null;
  try {
    const { repositoryDelta, selectDrawn, withoutCredentials } = await import(modules['explain/src/repo-delta.mjs']);
    let repositoryUrl = options.repoUrl ? withoutCredentials(options.repoUrl) : null;
    let base;
    let head;
    if (options.byRef) {
      const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: repo, encoding: 'utf8' });
      if (top.status !== 0) throw new DeltaFailure(`delta: ${repo} is not a git repository (--repo).`);
      const root = path.resolve(top.stdout.trim());
      base = scanRevision(root, options.base, 'base', scratch, live);
      head = scanRevision(root, options.head, 'head', scratch, live);
      if (!repositoryUrl) {
        // Read from the repository's own configuration, never inferred. A
        // remote no forge adapter recognises simply yields unlinked citations.
        repositoryUrl = await originWithoutCredentials(root);
      }
    } else {
      base = readDeltaScan(path.resolve(options.baseScan), 'base', scratch);
      head = readDeltaScan(path.resolve(options.headScan), 'head', scratch);
    }

    const delta = repositoryDelta(base, head, { repository: repositoryUrl });
    const formats = options.outDir ? ['json', 'markdown', 'html', 'svg-light', 'svg-dark']
      : [options.format === 'svg' ? `svg-${options.theme ?? 'light'}` : options.format];
    const targetFor = (format) => (options.outDir
      ? path.join(path.resolve(options.outDir), DELTA_FILES[format])
      : path.resolve(options.out ?? DELTA_FILES[format]));

    const written = [];
    const write = (format, content) => {
      const target = targetFor(format);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content);
      written.push(target);
    };
    if (formats.includes('json')) write('json', `${JSON.stringify(delta, null, 2)}\n`);
    if (formats.includes('markdown')) {
      const { deltaSection } = await import(modules['explain/src/pr-report.mjs']);
      write('markdown', `${deltaSection(delta).lines.join('\n')}\n\n> ${delta.claim}\n`);
    }

    const drawn = selectDrawn(delta, { budget: options.budget });
    // An empty picture is an answer, not an error: the JSON and markdown still
    // say what changed (nothing that can be drawn), so they are kept.
    const nothingToDraw = !drawn.nodes.length;
    // ...but a run that asked for nothing BUT the picture gets no picture, and
    // exiting 0 there left a script to find no file at the path it named. It
    // fails as `map` and `hotspots` do on a blank page, naming the formats
    // that still answer. --out-dir (the action's call) asks for everything
    // there is, so it keeps the text and succeeds.
    if (nothingToDraw && !options.outDir && formats.every((format) => format === 'html' || format.startsWith('svg-'))) {
      throw new DeltaFailure(`delta: nothing to draw: neither revision has a component to show, so no ${options.format} was written.\n`
        + 'The delta itself is still an answer: --format json or --format markdown writes what changed.');
    }
    if (nothingToDraw && formats.some((format) => format === 'html' || format.startsWith('svg-'))) {
      console.log('delta: nothing to draw: neither revision has a component to show, so no diagram was written.');
    }
    if (!nothingToDraw && formats.some((format) => format === 'html' || format.startsWith('svg-'))) {
      const [{ viewToDocument, safeId }, view, { toStaticSvg }, { resolveTokens }] = await Promise.all([
        import(modules['layout/src/document.mjs']),
        import('../delta/repository-delta-view.mjs'),
        import('../renderers/shared/svg-static.mjs'),
        import(modules['viewer/src/tokens/tokens.mjs']),
      ]);
      const title = options.title ?? (repositoryUrl ? repositoryUrl.replace(/\.git$/, '').split(/[/:]/).filter(Boolean).pop() : path.basename(repo));
      const { document, nodeIds, edgeIds } = view.deltaDocument(delta, drawn, {
        viewToDocument, safeId, title, locale: options.lang,
      });
      const documentFile = path.join(scratch, 'delta.architecture.json');
      const artifactFile = path.join(scratch, 'delta.html');
      fs.writeFileSync(documentFile, JSON.stringify(document));
      const rendered = runNode([rendererPath('architecture'), documentFile, artifactFile], { stdio: ['ignore', 'pipe', 'pipe'] });
      const interruption = deltaInterruption(rendered, 'rendering the union diagram');
      if (interruption) throw interruption;
      if (rendered.status !== 0) {
        throw new DeltaFailure(`delta: the union diagram did not render.\n${String(rendered.stderr || rendered.stdout || '').trim().slice(0, 2000)}`);
      }
      const artifact = fs.readFileSync(artifactFile, 'utf8');
      const svg = artifact.match(/<svg viewBox="0 0 [^"]+" role="graphics-document"[\s\S]*?<\/svg>/)?.[0];
      if (!svg) throw new DeltaFailure('delta: the rendered union diagram holds no diagram svg.');
      const css = [...artifact.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((match) => match[1]).join('\n');
      const preset = /<html[^>]*\sdata-preset="([^"]*)"/.exec(artifact)?.[1] ?? 'classic';
      const annotated = view.annotateDeltaSvg(svg, delta, { nodeIds, edgeIds }, { locale: options.lang });
      if (formats.includes('html')) {
        write('html', view.renderDeltaHtml({
          delta, drawn, svg: annotated, css, nodeIds, edgeIds, title, locale: options.lang,
          theme: options.theme ?? 'light', preset,
        }));
      }
      for (const theme of ['light', 'dark']) {
        if (!formats.includes(`svg-${theme}`)) continue;
        const { tokens } = resolveTokens(preset, theme);
        write(`svg-${theme}`, view.deltaStaticSvg({ svg: annotated, css, tokens, theme, toStaticSvg }));
      }
    }

    const { components: c, relationships: r } = delta.summary;
    console.log(`delta: components +${c.added} -${c.removed} ~${c.changed}, relationships +${r.added} -${r.removed} ~${r.changed} `
      + `(${String(delta.base.revision ?? '?').slice(0, 12)} -> ${String(delta.head.revision ?? '?').slice(0, 12)})`);
    for (const gap of delta.gaps) console.log(`gap ${gap.code}: ${gap.message}`);
    for (const target of written) console.log(`wrote ${target}`);
  } catch (error) {
    if (!(error instanceof DeltaFailure)) throw error;
    failure = error;
  } finally {
    for (const entry of live.splice(0)) removeDeltaWorktree(entry);
    removeDeltaScratch(scratch);
    process.removeListener('SIGINT', interrupted);
    process.removeListener('SIGTERM', interrupted);
  }
  if (failure) fail(failure.message, failure.exitCode);
}

function commandMap(argv) {
  // Parsed by walking, not by filtering: `--out <dir>` takes a value, and
  // partitioning argv into "starts with --" and "everything else" put that
  // value into the positional list, where it would have been read as the
  // target directory or the output file.
  const positional = [];
  let quiet = false;
  let outFlag = null;
  let repoUrl = null;
  let revision = null;
  let autorun = false;
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i];
    if (value === '--quiet') { quiet = true; continue; }
    // Forwarded to the scan step: read what the repository runs by itself.
    if (value === '--autorun') { autorun = true; continue; }
    if (value === '--out') { outFlag = argv[i + 1]; i += 1; continue; }
    // Forwarded to the layout step, which is the only one that reads them.
    // Without this the layout drops every citation and prints advice --
    // "pass --repo-url and --revision" -- that `map` made impossible to
    // follow, because the loop below swallows any flag it does not know.
    if (value === '--repo-url') { repoUrl = argv[i + 1]; i += 1; continue; }
    if (value === '--revision') { revision = argv[i + 1]; i += 1; continue; }
    if (value.startsWith('--')) continue;
    positional.push(value);
  }
  const target = path.resolve(positional[0] ?? '.');
  if (!fs.existsSync(target)) fail(`No such directory: ${target}`);

  // Where the intermediates land. Default is `<target>/scan`, which is what
  // this always did; `--out` exists because `map` writing five JSON files into
  // somebody's repository is a surprise, and the first person to run it on
  // their own code said so.
  const outDir = path.resolve(outFlag ?? path.join(target, 'scan'));
  fs.mkdirSync(outDir, { recursive: true });
  const at = (name) => path.join(outDir, name);

  // Every step is told its input and output explicitly. They used to rely on
  // each defaulting to `<root>/scan`, which is fine until the two disagree.
  const steps = [
    ['scanner/bin/scan.mjs', ['--out', outDir, ...(autorun ? ['--autorun'] : [])]],
    ['model/bin/model.mjs', ['--from-graph', '--graph', at('evidence-graph.json'), '--out', at('model.json')]],
    ['compile/bin/compile.mjs', ['--model', at('model.json'), '--out', at('view.json')]],
    ['layout/bin/layout.mjs', ['--view', at('view.json'), '--out', at('diagram.json'),
      ...(repoUrl ? ['--repo-url', repoUrl] : []),
      ...(revision ? ['--revision', revision] : [])]],
  ];
  for (const [rel, extra] of steps) {
    const script = pipelineStep(rel);
    if (!script) {
      fail(`This build has no ${rel.split('/')[0]} step.

`
        + `Run it from a checkout, or reinstall mirofy-cli -- the published package `
        + `carries the pipeline under core/pipeline/.`);
    }
    const step = spawnSync(process.execPath, [script, ...extra, '--root', target],
      { cwd: target, stdio: quiet ? 'ignore' : 'inherit' });
    if (step.status !== 0) {
      fail(`mirofy map failed at ${rel.split('/')[0]}. The step above printed why.`);
    }
  }

  const diagram = at('diagram.json');
  if (!fs.existsSync(diagram)) fail(`The pipeline produced no diagram at ${diagram}.`);
  const view = JSON.parse(fs.readFileSync(at('view.json'), 'utf8'));
  const drawn = (view.components ?? view.nodes ?? []).length;
  if (!drawn) {
    // An empty diagram is a real answer about a repository, and saying so is
    // better than rendering a blank page and calling it a success.
    // The most important place to explain it: nothing was drawn, and the
    // reason is almost always that nothing could be read.
    const why = coverageNote(outDir);
    fail([
      'Nothing to draw: no dependencies between source directories were found.',
      why ? `${NEWLINE}${why}` : `Look at ${at('coverage.md')} for what was read and what was not.`,
    ].join(NEWLINE));
  }

  // --out is where the run's output goes, the diagram included. It moved the
  // five intermediates and left architecture.html in the repository, which is
  // not what the flag is called and not what the README promised -- somebody
  // following it had to discover the positional argument to keep their tree
  // clean, having asked for exactly that. An explicit path still wins over
  // both, because someone who names a file has said where they want it.
  const output = path.resolve(positional[1] ?? path.join(outFlag ? outDir : target, 'architecture.html'));
  commandRender(['architecture', diagram, output, '--repo-root', target]);
  console.log(`${NEWLINE}mirofy map: ${drawn} component(s) -> ${output}`);

  const note = coverageNote(outDir);
  if (note) console.log(`${NEWLINE}WARNING: ${note}`);
}

// A repository's directory tree, drawn as a tree diagram.
//
// No pipeline: a directory tree needs the file inventory and nothing the
// model or the layout adds, so this asks the scanner's own inventory function
// -- the one the coverage report counts -- and groups it. Running the scan
// for it would take a minute on a large repository to produce facts this
// diagram never reads.
async function commandTree(argv) {
  const positional = [];
  let depth = 3;
  let outFlag = null;
  let repoUrl = null;
  let revision = null;
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i];
    if (value === '--depth') { depth = Number(argv[i + 1]); i += 1; continue; }
    if (value === '--out') { outFlag = argv[i + 1]; i += 1; continue; }
    if (value === '--repo-url') { repoUrl = argv[i + 1]; i += 1; continue; }
    if (value === '--revision') { revision = argv[i + 1]; i += 1; continue; }
    if (value.startsWith('--')) fail(`tree: unknown option ${value}`);
    positional.push(value);
  }
  if (!Number.isInteger(depth) || depth < 1) fail('tree: --depth must be a whole number of at least 1.');
  // Both or neither: a URL without a revision is a link to whatever the
  // branch says tomorrow, which is not evidence of what was drawn today.
  if (Boolean(repoUrl) !== Boolean(revision)) fail('tree: --repo-url and --revision go together; pass both or neither.');
  const target = path.resolve(positional[0] ?? '.');
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) fail(`No such directory: ${target}`);

  // Resolved like a pipeline step, so a checkout reads the workspace scanner
  // and never a stale bundled copy of it.
  const inventory = pipelineStep('scanner/src/files.mjs');
  if (!inventory) fail('This build has no scanner. Run it from a checkout, or reinstall mirofy-cli.');
  const [{ repositoryFiles, SKIP_DIRS }, treeModule] = await Promise.all([
    import(pathToFileURL(inventory).href),
    import('../renderers/tree/repository-tree.mjs'),
  ]);

  // Pinned, the inventory is the revision's, because the citations are
  // verified at that revision and the counts have to describe the same
  // thing. Unpinned, it is the working tree, and the subtitle says so.
  let pinned = null;
  let listed;
  if (revision) {
    const git = (...gitArgs) => spawnSync('git', gitArgs, { cwd: target, encoding: 'utf8' });
    const top = git('rev-parse', '--show-toplevel');
    if (top.status !== 0) fail(`tree: --revision needs a git repository, and ${target} is not one.`);
    // Asked of git rather than compared as paths: Windows short names
    // (RUNNER~1) and symlinked temp dirs spell one directory two ways.
    if (git('rev-parse', '--show-prefix').stdout.trim() !== '') {
      fail(`tree: --revision draws a whole repository; run it on the repository root, ${top.stdout.trim()}.`);
    }
    const resolved = git('rev-parse', '--verify', '--quiet', `${revision}^{commit}`);
    if (resolved.status !== 0) fail(`tree: ${revision} is not a commit in ${target}.`);
    pinned = resolved.stdout.trim();
    listed = treeModule.inventoryAtRevision(target, pinned, SKIP_DIRS);
  } else {
    listed = treeModule.inventoryOfWorkingTree(target, repositoryFiles(target), SKIP_DIRS);
  }
  if (!listed.files.length) {
    fail(`Nothing to draw: ${target} holds no files the scanner reads${pinned ? ` at ${pinned.slice(0, 7)}` : ''}.`);
  }
  const { document, omitted, cause, drawnDepth } = treeModule.repositoryTree(listed.files, {
    name: path.basename(target),
    depth,
    ...(pinned ? { repository: { url: repoUrl, revision: pinned }, source: 'revision' } : { source: 'working-tree' }),
    excluded: listed.excluded,
    dotDirectories: listed.dotDirectories,
    skippedDirectories: listed.skippedDirectories,
  });

  // Both default to `<target>/scan`, which the scanner skips by name, so a
  // second run never counts the first run's output as part of the repository.
  const outDir = path.resolve(outFlag ?? path.join(target, 'scan'));
  const input = path.join(outDir, 'tree.json');
  const output = path.resolve(positional[1] ?? path.join(outDir, 'tree.html'));
  // Checked before anything is written. The page must not land on the
  // document it is rendered from (`mirofy tree . scan/tree.json`), and a
  // tree.json this command did not write is somebody else's file to keep.
  const { resolveOutputPath } = await import('../renderers/shared/output-path.mjs');
  try {
    resolveOutputPath({ requestedOutput: output, inputPaths: [input], inputDescription: `${input}, the tree document it is rendered from` });
  } catch (error) {
    fail(`tree: ${error.message} Name an output other than ${path.relative(process.cwd(), input) || input}.`);
  }
  if (fs.existsSync(input)) {
    let previous;
    try { previous = JSON.parse(fs.readFileSync(input, 'utf8')); } catch { previous = null; }
    if (previous?.diagram_type !== 'tree') {
      fail(`tree: ${input} exists and was not written by mirofy tree; move it or pass --out <dir>.`);
    }
  }
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(input, `${JSON.stringify(document, null, 2)}${NEWLINE}`);
  const result = runNode([rendererPath('tree'), input, output], {
    env: rendererEnv(null, pinned ? target : null),
  });
  if (result.status !== 0) exitFrom(result);
  const drawn = document.nodes.length;
  console.log(`${NEWLINE}mirofy tree: ${drawn} director${drawn === 1 ? 'y' : 'ies'} from ${listed.files.length} file(s)`
    + `${pinned ? ` at ${pinned.slice(0, 7)}` : ' in the working tree'} -> ${output}`);
  if (cause === 'depth') {
    console.log(`NOTE: ${omitted} deeper director${omitted === 1 ? 'y was' : 'ies were'} not drawn; raise --depth to include them.`);
  } else if (cause === 'node-cap') {
    // Raising --depth cannot help here: the cap is what cut the tree.
    console.log(`NOTE: a tree holds at most 400 directories, so ${omitted} director${omitted === 1 ? 'y is' : 'ies are'} `
      + `not drawn (complete to depth ${drawnDepth}). Point it at a subdirectory to see further down.`);
  }
  const gaps = Array.isArray(document.gaps) ? document.gaps.length : 0;
  if (gaps) console.log(`NOTE: ${gaps} gap(s) recorded in ${input} and shown in the artifact.`);
}

// A repository's class hierarchy, drawn as a class diagram.
//
// Like `tree`, no pipeline: supertype clauses are read straight from the
// declarations, with the scanner's own inventory and its own per-language
// comment and string strippers, so a declaration inside a comment is never
// read as one. Pinned to --revision, files are read at that commit and every
// class and relation cites the line it came from there.
async function commandClass(argv) {
  const positional = [];
  let outFlag = null;
  let repoUrl = null;
  let revision = null;
  let maxClasses = 200;
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i];
    if (value === '--out') { outFlag = argv[i + 1]; i += 1; continue; }
    if (value === '--repo-url') { repoUrl = argv[i + 1]; i += 1; continue; }
    if (value === '--revision') { revision = argv[i + 1]; i += 1; continue; }
    if (value === '--max-classes') { maxClasses = Number(argv[i + 1]); i += 1; continue; }
    if (value.startsWith('--')) fail(`class: unknown option ${value}`);
    positional.push(value);
  }
  if (!Number.isInteger(maxClasses) || maxClasses < 1 || maxClasses > 400) fail('class: --max-classes must be a whole number from 1 to 400.');
  if (repoUrl && !revision) fail('class: --repo-url needs --revision: a link to a branch is not evidence of what was drawn.');
  const target = path.resolve(positional[0] ?? '.');
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) fail(`No such directory: ${target}`);

  const inventory = pipelineStep('scanner/src/files.mjs');
  const adapters = ['imports', 'java', 'kotlin', 'csharp'].map((name) => pipelineStep(`scanner/src/adapters/${name}.mjs`));
  if (!inventory || adapters.some((entry) => !entry)) fail('This build has no scanner. Run it from a checkout, or reinstall mirofy-cli.');
  const [{ repositoryFiles, SKIP_DIRS }, ts, java, kotlin, csharp, treeModule, classModule] = await Promise.all([
    import(pathToFileURL(inventory).href),
    ...adapters.map((entry) => import(pathToFileURL(entry).href)),
    import('../renderers/tree/repository-tree.mjs'),
    import('../renderers/class/repository-classes.mjs'),
  ]);
  const strippers = { ts: ts.stripNonCode, java: java.stripNonCode, kotlin: kotlin.stripNonCode, csharp: csharp.stripNonCode };

  let pinned = null;
  let listed;
  let read;
  let repository;
  // The origin remote, as an https URL without credentials, is where the citations link.
  const webOrigin = await originWebUrlOf(target);
  const originUrl = () => webOrigin;
  if (!revision) {
    // Unpinned, but a clean checkout at its root IS HEAD: cite there, so the
    // lines link to something. Anything uncommitted (outside the directories
    // the scanner skips, such as this command's own scan/) and the working
    // tree is what is drawn, uncited, as the subtitle says.
    const git = (...gitArgs) => spawnSync('git', gitArgs, { cwd: target, encoding: 'utf8' });
    const atRoot = git('rev-parse', '--show-prefix');
    const status = git('status', '--porcelain', '--untracked-files=all');
    const dirty = status.status !== 0 || status.stdout.split('\n').filter(Boolean)
      .some((line) => !SKIP_DIRS.has(line.slice(3).replace(/^"/, '').split('/')[0]));
    if (atRoot.status === 0 && atRoot.stdout.trim() === '' && !dirty && (repoUrl || originUrl())) revision = 'HEAD';
  }
  if (revision) {
    const git = (...gitArgs) => spawnSync('git', gitArgs, { cwd: target, encoding: 'utf8' });
    const top = git('rev-parse', '--show-toplevel');
    if (top.status !== 0) fail(`class: --revision needs a git repository, and ${target} is not one.`);
    if (git('rev-parse', '--show-prefix').stdout.trim() !== '') {
      fail(`class: --revision reads a whole repository; run it on the repository root, ${top.stdout.trim()}.`);
    }
    const resolved = git('rev-parse', '--verify', '--quiet', `${revision}^{commit}`);
    if (resolved.status !== 0) fail(`class: ${revision} is not a commit in ${target}.`);
    pinned = resolved.stdout.trim();
    if (!repoUrl) {
      repoUrl = originUrl();
      if (!repoUrl) fail('class: --revision cites lines at a repository URL, and origin has no https URL; pass --repo-url.');
    }
    repository = { url: repoUrl, revision: pinned };
    listed = treeModule.inventoryAtRevision(target, pinned, SKIP_DIRS);
    read = classModule.readerAtRevision(target, pinned, listed.files);
  } else {
    listed = treeModule.inventoryOfWorkingTree(target, repositoryFiles(target), SKIP_DIRS);
    read = classModule.readerOfWorkingTree(target);
  }
  const { document, omitted, declared, read: readCount } = classModule.repositoryClasses(listed.files, {
    name: path.basename(target), read, strippers, repository, maxClasses,
  });
  if (!declared) {
    fail(`Nothing to draw: no class, interface or enum declarations found in ${readCount} TS/JS, Java, Kotlin or C# file(s) in ${target}${pinned ? ` at ${pinned.slice(0, 7)}` : ''}.`);
  }

  const outDir = path.resolve(outFlag ?? path.join(target, 'scan'));
  fs.mkdirSync(outDir, { recursive: true });
  const input = path.join(outDir, 'class.json');
  fs.writeFileSync(input, `${JSON.stringify(document, null, 2)}${NEWLINE}`);
  const output = path.resolve(positional[1] ?? path.join(outDir, 'class.html'));
  const result = runNode([rendererPath('class'), input, output], {
    env: rendererEnv(null, pinned ? target : null),
  });
  if (result.status !== 0) exitFrom(result);
  console.log(`${NEWLINE}mirofy class: ${document.classes.length} class(es), ${document.relations.length} relation(s) from ${readCount} file(s)`
    + `${pinned ? ` at ${pinned.slice(0, 7)}` : ' in the working tree'} -> ${output}`);
  if (omitted) console.log(`NOTE: a class diagram holds at most ${maxClasses} classes, so ${omitted} are not drawn. Point it at a subdirectory to see the rest.`);
  console.log(`NOTE: ${document.gaps.length} gap(s) recorded in ${input} and shown in the artifact.`);
}

// A repository's database schema, drawn as an ERD.
//
// Like `class`, no pipeline: SQL migrations are replayed in order and
// schema.prisma is read directly, by renderers/erd/repository-erd.mjs. Every
// table and key is one a statement declared; what it could not read is a
// recorded gap, shown in the artifact. Pinned to --revision (or a clean
// checkout, which is HEAD), every table, column and key cites the line that
// last shaped it.
async function commandErd(argv) {
  const positional = [];
  let outFlag = null;
  let repoUrl = null;
  let revision = null;
  let maxTables = 150;
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i];
    if (value === '--out') { outFlag = argv[i + 1]; i += 1; continue; }
    if (value === '--repo-url') { repoUrl = argv[i + 1]; i += 1; continue; }
    if (value === '--revision') { revision = argv[i + 1]; i += 1; continue; }
    if (value === '--max-tables') { maxTables = Number(argv[i + 1]); i += 1; continue; }
    if (value.startsWith('--')) fail(`erd: unknown option ${value}`);
    positional.push(value);
  }
  if (!Number.isInteger(maxTables) || maxTables < 1 || maxTables > 400) fail('erd: --max-tables must be a whole number from 1 to 400.');
  if (repoUrl && !revision) fail('erd: --repo-url needs --revision: a link to a branch is not evidence of what was drawn.');
  const target = path.resolve(positional[0] ?? '.');
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) fail(`No such directory: ${target}`);

  const inventory = pipelineStep('scanner/src/files.mjs');
  if (!inventory) fail('This build has no scanner. Run it from a checkout, or reinstall mirofy-cli.');
  const [{ repositoryFiles, SKIP_DIRS }, treeModule, erdModule, { resolveOutputPath }] = await Promise.all([
    import(pathToFileURL(inventory).href),
    import('../renderers/tree/repository-tree.mjs'),
    import('../renderers/erd/repository-erd.mjs'),
    import('../renderers/shared/output-path.mjs'),
  ]);

  const git = (...gitArgs) => spawnSync('git', gitArgs, { cwd: target, encoding: 'utf8' });
  // The origin remote, as an https URL without credentials, is where the citations link.
  const webOrigin = await originWebUrlOf(target);
  const originUrl = () => webOrigin;
  if (!revision) {
    // Unpinned, but a clean checkout at its root IS HEAD: cite there. With
    // anything uncommitted the working tree is drawn, uncited, as the
    // subtitle says.
    const atRoot = git('rev-parse', '--show-prefix');
    const status = git('status', '--porcelain', '--untracked-files=all');
    const dirty = status.status !== 0 || status.stdout.split('\n').filter(Boolean)
      .some((line) => !SKIP_DIRS.has(line.slice(3).replace(/^"/, '').split('/')[0]));
    if (atRoot.status === 0 && atRoot.stdout.trim() === '' && !dirty && (repoUrl || originUrl())) revision = 'HEAD';
  }
  let pinned = null;
  let listed;
  let read;
  let repository;
  if (revision) {
    const top = git('rev-parse', '--show-toplevel');
    if (top.status !== 0) fail(`erd: --revision needs a git repository, and ${target} is not one.`);
    if (git('rev-parse', '--show-prefix').stdout.trim() !== '') {
      fail(`erd: --revision reads a whole repository; run it on the repository root, ${top.stdout.trim()}.`);
    }
    const resolved = git('rev-parse', '--verify', '--quiet', `${revision}^{commit}`);
    if (resolved.status !== 0) fail(`erd: ${revision} is not a commit in ${target}.`);
    pinned = resolved.stdout.trim();
    if (!repoUrl) {
      repoUrl = originUrl();
      if (!repoUrl) fail('erd: --revision cites lines at a repository URL, and origin has no https URL; pass --repo-url.');
    }
    repository = { url: repoUrl, revision: pinned };
    listed = treeModule.inventoryAtRevision(target, pinned, SKIP_DIRS);
    read = erdModule.readerAtRevision(target, pinned, listed.files);
  } else {
    listed = treeModule.inventoryOfWorkingTree(target, repositoryFiles(target), SKIP_DIRS);
    read = erdModule.readerOfWorkingTree(target);
  }

  // Checked before anything is written. The page must not land on the
  // document it is rendered from, nor on a schema file it read (`mirofy erd .
  // schema.sql` would replace the schema with a picture of it), and an
  // erd.json this command did not write is somebody else's file to keep.
  const outDir = path.resolve(outFlag ?? path.join(target, 'scan'));
  const input = path.join(outDir, 'erd.json');
  const output = path.resolve(positional[1] ?? path.join(outDir, 'erd.html'));
  const schemaFiles = listed.files.filter((file) => erdModule.isSqlFile(file) || erdModule.isPrismaFile(file));
  // The page is HTML. An output named like a schema file is a slip: written,
  // it would replace one, or be replayed as a migration on the next run.
  if (erdModule.isSqlFile(output) || erdModule.isPrismaFile(output)) {
    fail(`erd: ${positional[1]} is named like a schema file; the ERD is HTML. Name an .html output.`);
  }
  try {
    resolveOutputPath({ requestedOutput: output, inputPaths: [input], inputDescription: `${input}, the ERD document it is rendered from` });
  } catch (error) {
    fail(`erd: ${error.message} Name an output other than ${path.relative(process.cwd(), input) || input}.`);
  }
  for (const file of schemaFiles) {
    try {
      resolveOutputPath({ requestedOutput: output, inputPaths: [path.join(target, file)], inputDescription: `${file}, a schema file it reads` });
    } catch (error) {
      fail(`erd: ${error.message} Name an output other than ${file}.`);
    }
  }
  if (fs.existsSync(input)) {
    let previous;
    try { previous = JSON.parse(fs.readFileSync(input, 'utf8')); } catch { previous = null; }
    if (previous?.diagram_type !== 'erd') {
      fail(`erd: ${input} exists and was not written by mirofy erd; move it or pass --out <dir>.`);
    }
  }

  const { document, omitted, tables, sources, kind } = erdModule.repositoryErd(listed.files, {
    name: path.basename(target), read, repository, maxTables,
  });
  if (!tables) {
    const where = `${target}${pinned ? ` at ${pinned.slice(0, 7)}` : ''}`;
    fail(`Nothing to draw: no tables found in ${schemaFiles.length} SQL or Prisma schema file(s) in ${where}.`);
  }

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(input, `${JSON.stringify(document, null, 2)}${NEWLINE}`);
  const result = runNode([rendererPath('erd'), input, output], {
    env: rendererEnv(null, pinned ? target : null),
  });
  if (result.status !== 0) exitFrom(result);
  const from = kind === 'prisma' ? `${sources.length} Prisma schema file(s)` : `${sources.length} SQL file(s)`;
  console.log(`${NEWLINE}mirofy erd: ${document.entities.length} table(s), ${document.relationships.length} relationship(s) from ${from}`
    + `${pinned ? ` at ${pinned.slice(0, 7)}` : ' in the working tree'} -> ${output}`);
  if (omitted) console.log(`NOTE: an ERD here holds at most ${maxTables} tables, so ${omitted} are not drawn. Raise --max-tables, or point it at a subdirectory.`);
  if (document.gaps.length) console.log(`NOTE: ${document.gaps.length} gap(s) recorded in ${input} and shown in the artifact.`);
}

// Where change and structure meet, read from git history (rows 6.30, 6.31).
//
// In-process rather than a pipeline step: it needs the scan's facts AND the
// list of files each adapter read, which the scan bin does not write, and
// running the adapters here is the same work the scan step would do. The
// HTML is an ordinary architecture document rendered by the ordinary
// renderer, so it inherits every check that renderer already passes.
/**
 * The origin remote with any credentials removed, or null.
 *
 * CI checkouts often store `https://user:token@host/...` as the remote, and
 * every page that cites a repository writes this URL into a file that is
 * shared. Every command reads the origin through evidence/src/origin.mjs,
 * whose `withoutCredentials` is the one place that knows how to strip it, for
 * https, ssh and scp-style remotes alike.
 *
 * @param {string} cwd
 * @returns {Promise<string|null>}
 */
async function originWithoutCredentials(cwd) {
  const { originRemote } = await import(bundledModule('evidence/src/origin.mjs'));
  return originRemote(cwd);
}

/**
 * The origin as an https web URL for citation links, credential-free
 * (evidence/src/origin.mjs), or null.
 *
 * @param {string} cwd
 * @returns {Promise<string|null>}
 */
async function originWebUrlOf(cwd) {
  const { originWebUrl } = await import(bundledModule('evidence/src/origin.mjs'));
  return originWebUrl(cwd);
}

async function commandHotspots(argv) {
  const positional = [];
  const flags = { since: '12.months', top: '10', format: 'text' };
  const VALUED = new Set(['--repo', '--since', '--max-commits', '--top', '--format', '--out',
    '--min-revs', '--min-coupling-revs', '--min-shared', '--min-coupling', '--max-changeset']);
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i];
    if (value === '--json') { flags.format = 'json'; continue; }
    if (VALUED.has(value)) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) fail(`hotspots: ${value} needs a value.`);
      flags[value.slice(2)] = next;
      i += 1;
      continue;
    }
    if (value.startsWith('--')) fail(`hotspots: unknown flag ${value}.${NEWLINE}${NEWLINE}${usage()}`);
    positional.push(value);
  }
  if (!['text', 'json', 'html'].includes(flags.format)) {
    fail(`hotspots: --format must be text, json or html, not ${JSON.stringify(flags.format)}.`);
  }
  // A count that is not a whole number is refused rather than read as NaN,
  // which every comparison below would quietly treat as false.
  const whole = (name, minimum) => {
    if (flags[name] === undefined) return undefined;
    const number = Number(flags[name]);
    if (!Number.isInteger(number) || number < minimum) {
      fail(`hotspots: --${name} must be a whole number of at least ${minimum}, not ${JSON.stringify(flags[name])}.`);
    }
    return number;
  };
  const top = whole('top', 1);
  const maxCommits = whole('max-commits', 1) ?? null;
  const options = {
    // Two thresholds, two flags: --min-revs once set both, so asking to rank
    // files with three commits quietly lowered the coupling floor from 5 to 3.
    minRevisions: whole('min-revs', 1),
    minCouplingRevisions: whole('min-coupling-revs', 1),
    minSharedRevisions: whole('min-shared', 1),
    minCouplingDegree: whole('min-coupling', 0),
    maxChangeset: whole('max-changeset', 2),
  };
  const target = path.resolve(flags.repo ?? positional[0] ?? '.');
  if (!fs.existsSync(target)) fail(`No such directory: ${target}`);

  const { hotspotsForRepository } = await import(bundledModule('explain/src/hotspots-repo.mjs'));
  const { renderHotspotsText, hotspotsDocument } = await import(bundledModule('explain/src/hotspots-view.mjs'));
  const { SinceError } = await import(bundledModule('explain/src/git-history.mjs'));
  const outDir = path.resolve(flags.out ?? path.join(target, 'scan'));
  const htmlOutput = path.resolve(positional[1] ?? path.join(flags.out ? outDir : target, 'hotspots.html'));
  let analysed;
  try {
    // The exact files an earlier --format html run wrote do not count as a
    // change to the checkout; anything else that differs from the revision does.
    const ownOutputs = [path.join(outDir, 'hotspots.json'), path.join(outDir, 'hotspots.architecture.json'), htmlOutput];
    analysed = await hotspotsForRepository(target, { since: flags.since, maxCommits, options, ownOutputs });
  } catch (error) {
    if (error instanceof SinceError) fail(`hotspots: ${error.message}`);
    const detail = String(error.stderr || error.message || error).split(NEWLINE)[0];
    fail(`hotspots: could not read git history at ${target}: ${detail}${NEWLINE}`
      + 'Hotspots are measured from commits, so the directory must be a git repository with at least one commit.');
  }
  const { report } = analysed;
  for (const warning of report.warnings ?? []) process.stderr.write(`mirofy hotspots: warning: ${warning}${NEWLINE}`);

  if (flags.format === 'json') {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  if (flags.format === 'text') {
    console.log(renderHotspotsText(report, { top }));
    return;
  }

  if (!report.components.length) {
    fail('hotspots: no component has enough commits in the window to rank, so there is nothing to draw. '
      + 'Widen --since, or use --format text to see why.', 1);
  }
  fs.mkdirSync(outDir, { recursive: true });
  // The citations verify against a pinned public commit, read from the
  // repository the same way `map` reads it. Without a remote they are
  // dropped, never shown unverifiable.
  let repository = null;
  try {
    const url = await originWithoutCredentials(target);
    if (url) repository = { url: url.replace(/[.]git$/i, ''), revision: report.revision };
  } catch {
    repository = null;
  }
  const document = hotspotsDocument(report, {
    repository,
    manifests: analysed.manifests,
    componentDependencies: analysed.componentDependencies,
    title: `${path.basename(target)} hotspots`,
    top,
  });
  const input = path.join(outDir, 'hotspots.architecture.json');
  fs.writeFileSync(path.join(outDir, 'hotspots.json'), `${JSON.stringify(report, null, 2)}${NEWLINE}`);
  fs.writeFileSync(input, `${JSON.stringify(document, null, 2)}${NEWLINE}`);
  const output = htmlOutput;
  await commandRender(['architecture', input, output, '--repo-root', target]);
  console.log(`${NEWLINE}mirofy hotspots: ${document.components.length} component(s), `
    + `${report.coupling.components.length} coupled pair(s), ${report.gaps.length} gap(s) -> ${output}`);
}

async function commandImpact(argv) {
  const positional = [];
  const flags = { format: 'text', top: '40', testPatterns: [] };
  const VALUED = new Set(['--repo', '--base', '--head', '--files', '--depth', '--max-files', '--top', '--format', '--out',
    '--rules', '--test-pattern']);
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i];
    if (value === '--json') { flags.format = 'json'; continue; }
    if (value === '--staged') { flags.staged = true; continue; }
    if (value === '--working-tree') { flags.workingTree = true; continue; }
    if (value === '--no-base-scan') { flags.noBaseScan = true; continue; }
    if (VALUED.has(value)) {
      const next = argv[i + 1];
      // `--files -` reads the list from stdin, so a lone dash is a value here.
      if (next === undefined || (next.startsWith('--') && next !== '-')) fail(`impact: ${value} needs a value.`);
      if (value === '--test-pattern') flags.testPatterns.push(next);
      else flags[value.slice(2)] = next;
      i += 1;
      continue;
    }
    if (value.startsWith('--')) fail(`impact: unknown flag ${value}.${NEWLINE}${NEWLINE}${usage()}`);
    positional.push(value);
  }
  if (!['text', 'json', 'markdown', 'html'].includes(flags.format)) {
    fail(`impact: --format must be text, json, markdown or html, not ${JSON.stringify(flags.format)}.`);
  }
  const whole = (name, minimum) => {
    if (flags[name] === undefined) return undefined;
    const number = Number(flags[name]);
    if (!Number.isInteger(number) || number < minimum) {
      fail(`impact: --${name} must be a whole number of at least ${minimum}, not ${JSON.stringify(flags[name])}.`);
    }
    return number;
  };
  const depth = whole('depth', 1) ?? null;
  const maxFiles = whole('max-files', 1);
  const top = whole('top', 1);
  const target = path.resolve(flags.repo ?? positional[0] ?? '.');
  if (!fs.existsSync(target)) fail(`No such directory: ${target}`);

  // An explicit list: comma-separated, or one path per line (or NUL-separated,
  // as `git diff --name-only -z` prints) on stdin with `--files -`. Paths are
  // relative to the directory analysed; an absolute one is made so.
  let files;
  if (flags.files !== undefined) {
    const raw = flags.files === '-' ? fs.readFileSync(0, 'utf8').split(/[\n\r\u0000]+/) : flags.files.split(',');
    files = raw.map((entry) => entry.trim()).filter(Boolean)
      .map((entry) => (path.isAbsolute(entry) ? path.relative(target, entry) : entry).split(path.sep).join('/'));
    if (!files.length) fail('impact: --files named no file.');
  }

  const { impactForRepository, ChangeSetError } = await import(bundledModule('explain/src/impact-repo.mjs'));
  const { renderImpactText, renderImpactMarkdown, impactDocument } = await import(bundledModule('explain/src/impact-view.mjs'));
  const outDir = path.resolve(flags.out ?? path.join(target, 'scan'));
  const htmlOutput = path.resolve(positional[1] ?? path.join(flags.out ? outDir : target, 'impact.html'));
  let analysed;
  try {
    analysed = await impactForRepository(target, {
      base: flags.base, head: flags.head, files, staged: Boolean(flags.staged), workingTree: Boolean(flags.workingTree),
      scanBase: !flags.noBaseScan, depth, maxFiles,
      testPatterns: flags.testPatterns, // Relative to the scanned head, so a temporary checkout of a revision
      // reads that revision's rule file, not the working tree's.
      rulesPath: flags.rules,
      ownOutputs: [path.join(outDir, 'impact.json'), path.join(outDir, 'impact.architecture.json'), htmlOutput],
    });
  } catch (error) {
    if (error instanceof ChangeSetError || error instanceof TypeError) fail(`impact: ${error.message}`);
    const detail = String(error.stderr || error.message || error).split(NEWLINE)[0];
    fail(`impact: could not read the change at ${target}: ${detail}${NEWLINE}`
      + 'A change is read from git, so the directory must be a git repository with at least one commit.');
  }
  const { report } = analysed;
  for (const warning of report.warnings ?? []) process.stderr.write(`mirofy impact: warning: ${warning}${NEWLINE}`);

  if (flags.format === 'json') {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  if (flags.format === 'text') {
    console.log(renderImpactText(report, { top }));
    return;
  }
  if (flags.format === 'markdown') {
    console.log(renderImpactMarkdown(report, { top }));
    return;
  }
  const c = report.components;
  if (!c.changed.length && !c.impacted.length && !c.componentOnly.length) {
    fail('impact: the change touches no component, so there is nothing to draw. Use --format text to see why.', 1);
  }
  fs.mkdirSync(outDir, { recursive: true });
  // Citations verify against a pinned public commit; a change that exists
  // only in the index or the working tree has none, so they are dropped.
  let repository = null;
  if (report.head.kind === 'revision') {
    try {
      const url = await originWithoutCredentials(target);
      if (url) repository = { url: url.replace(/[.]git$/i, ''), revision: report.head.revision };
    } catch {
      repository = null;
    }
  }
  const document = impactDocument(report, {
    repository,
    manifests: analysed.head.manifests,
    relationships: analysed.head.model.relationships,
    title: `${path.basename(target)} impact`,
  });
  const input = path.join(outDir, 'impact.architecture.json');
  fs.writeFileSync(path.join(outDir, 'impact.json'), `${JSON.stringify(report, null, 2)}${NEWLINE}`);
  fs.writeFileSync(input, `${JSON.stringify(document, null, 2)}${NEWLINE}`);
  await commandRender(['architecture', input, htmlOutput, '--repo-root', target]);
  console.log(`${NEWLINE}mirofy impact: ${document.components.length} component(s), ${report.summary.reached} file(s) reached, `
    + `${report.gaps.length} gap(s) -> ${htmlOutput}`);
}

/**
 * `mirofy receipt`: one receipt for one change, in this process. Everything
 * the user passed is checked before anything is scanned. Without --ci it
 * reports and exits 0; with --ci it exits 1 when receiptFailures names a
 * reason (printed to stderr); 2 is input it cannot read.
 */
async function commandReceipt(argv) {
  const positional = [];
  const flags = { format: 'text' };
  const VALUED = new Set(['--repo', '--range', '--claims', '--rules', '--baseline', '--prove', '--setup', '--share', '--timeout',
    '--test-pattern', '--max-files', '--top', '--format', '--out', '--budget', '--theme', '--lang']);
  const share = [];
  const testPatterns = [];
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i];
    if (value === '--staged') { flags.staged = true; continue; }
    if (value === '--no-baseline') { flags.noBaseline = true; continue; }
    if (value === '--ci') { flags.ci = true; continue; }
    if (value === '--allow-unproven') { flags.allowUnproven = true; continue; }
    if (value === '--allow-gate-changes') { flags.allowGateChanges = true; continue; }
    if (VALUED.has(value)) {
      const next = argv[i + 1];
      // `--claims -` reads the claims from stdin, so a lone dash is a value here.
      if (next === undefined || (next.startsWith('--') && next !== '-')) fail(`receipt: ${value} needs a value.`);
      if (value === '--share') share.push(next);
      else if (value === '--test-pattern') testPatterns.push(next);
      else flags[value.slice(2)] = next;
      i += 1;
      continue;
    }
    if (value.startsWith('--')) fail(`receipt: unknown flag ${value}.${NEWLINE}${NEWLINE}${usage()}`);
    positional.push(value);
  }
  if (positional.length > 1) fail(`receipt: one directory at a time, not ${positional.length}.`);
  if (!['text', 'json', 'markdown', 'html'].includes(flags.format)) {
    fail(`receipt: --format must be text, json, markdown or html, not ${JSON.stringify(flags.format)}.`);
  }
  if (flags.format !== 'html') {
    for (const name of ['out', 'budget', 'theme', 'lang']) if (flags[name] !== undefined) fail(`receipt: --${name} only applies with --format html.`);
  } else {
    if (flags.budget !== undefined) {
      const budget = /^[0-9]+$/.test(flags.budget) ? Number(flags.budget) : NaN;
      if (!Number.isInteger(budget) || budget < 2) fail('receipt: --budget must be a whole number of at least 2.');
      flags.budget = budget;
    }
    if (flags.theme !== undefined && !['light', 'dark'].includes(flags.theme)) fail('receipt: --theme must be light or dark.');
    if (flags.lang !== undefined) {
      const { SUPPORTED_LOCALES } = await import('../renderers/shared/i18n.mjs');
      if (!SUPPORTED_LOCALES.includes(flags.lang)) fail(`receipt: --lang must be one of ${SUPPORTED_LOCALES.join(', ')}.`);
    }
  }
  if (flags.staged && flags.range !== undefined) {
    fail('receipt: --staged reads the index against HEAD and --range reads history; give one, not both.');
  }
  if (flags.baseline !== undefined && flags.noBaseline) {
    fail('receipt: --baseline names a baseline and --no-baseline turns it off; give one, not both.');
  }
  if (flags.prove === undefined) {
    for (const name of ['setup', 'timeout']) if (flags[name] !== undefined) fail(`receipt: --${name} only applies with --prove.`);
    if (share.length) fail('receipt: --share only applies with --prove.');
  } else if (!flags.prove.trim()) fail('receipt: --prove needs a command to run.');
  let timeoutSeconds;
  if (flags.timeout !== undefined) {
    timeoutSeconds = /^[0-9]+$/.test(flags.timeout) ? Number(flags.timeout) : 0;
    if (!(timeoutSeconds > 0)) fail(`receipt: --timeout wants a positive whole number of seconds, not ${JSON.stringify(flags.timeout)}.`);
  }
  const whole = (name, minimum) => {
    if (flags[name] === undefined) return undefined;
    const number = /^[0-9]+$/.test(flags[name]) ? Number(flags[name]) : NaN;
    if (!Number.isInteger(number) || number < minimum) {
      fail(`receipt: --${name} must be a whole number of at least ${minimum}, not ${JSON.stringify(flags[name])}.`);
    }
    return number;
  };
  const maxFiles = whole('max-files', 1);
  const top = whole('top', 1) ?? 40;
  // One loop, so the scan's record of computed import specifiers grows by one
  // site, not seven. The page's drawing modules load only for the page.
  const [{ parseRange }, { ChangeSetError }, { ClaimError }, { receiptForRepository },
    { renderReceiptText, renderReceiptMarkdown, renderReceiptJson, receiptFailures }, ...drawing] = await Promise.all(
    ['receipt', 'git-history', 'claims', 'receipt-repo', 'receipt-view', ...(flags.format === 'html' ? ['repo-delta'] : [])]
      .map((name) => `explain/src/${name}.mjs`)
      .concat(flags.format === 'html' ? ['layout/src/document.mjs'] : [])
      .map((rel) => import(bundledModule(rel))));
  if (flags.range !== undefined) {
    try { parseRange(flags.range); } catch (error) { fail(`receipt: ${error.message}`); }
  }
  const target = path.resolve(flags.repo ?? positional[0] ?? '.');
  if (!fs.existsSync(target)) fail(`No such directory: ${target}`);
  const outFile = flags.format === 'html' ? path.resolve(flags.out ?? 'receipt.html') : null;
  if (outFile && fs.existsSync(outFile) && fs.statSync(outFile).isDirectory()) {
    fail(`receipt: --out names a directory: ${outFile}. Name a file, such as receipt.html.`);
  }

  let claims = null;
  if (flags.claims !== undefined) {
    try {
      claims = JSON.parse(flags.claims === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(flags.claims, 'utf8'));
    } catch (error) {
      fail(`receipt: could not read ${flags.claims === '-' ? 'the claims on stdin' : `the claims at ${flags.claims}`}: ${error.message}`);
    }
  }
  const prove = flags.prove === undefined ? null : { command: flags.prove, setup: flags.setup ?? null, share, timeoutSeconds };

  // The delta names the repository only for a range, whose head is a commit anyone can fetch.
  const repository = flags.range !== undefined ? await originWithoutCredentials(target).catch(() => null) : null;
  let analysed;
  try {
    analysed = await receiptForRepository(target, {
      staged: Boolean(flags.staged),
      range: flags.range ?? null,
      claims,
      baseline: flags.noBaseline ? false : flags.baseline,
      prove,
      maxFiles,
      testPatterns,
      rulesPath: flags.rules,
      repository,
      // The page this run writes is never part of the change it describes.
      ownOutputs: outFile ? [outFile] : [],
    });
  } catch (error) {
    if (error instanceof ChangeSetError || error instanceof ClaimError) fail(`receipt: ${error.message}`);
    // Anything else that is not git failing is a fault in this command, not
    // input it cannot read: let it surface as one (exit 1, with its stack).
    if (error?.status === undefined && error?.stderr === undefined) throw error;
    const detail = String(error.stderr || error.message || error).split(NEWLINE)[0];
    fail(`receipt: could not read the change at ${target}: ${detail}${NEWLINE}`
      + 'A change is read from git, so the directory must be a git repository with at least one commit.');
  }
  const { receipt, warnings } = analysed;
  for (const warning of warnings) process.stderr.write(`mirofy receipt: warning: ${warning}${NEWLINE}`);
  if (flags.format === 'json') console.log(renderReceiptJson(receipt));
  else if (flags.format === 'markdown') console.log(renderReceiptMarkdown(receipt));
  else if (flags.format === 'html') {
    let failure = null;
    try {
      const [{ selectDrawn, deltaChanged }, { viewToDocument, safeId }] = drawing;
      await receiptPage({ receipt, flags, target, outFile, selectDrawn, deltaChanged, viewToDocument, safeId });
    } catch (error) {
      if (!(error instanceof DeltaFailure)) throw error;
      failure = error;
    }
    if (failure) fail(failure.message, failure.exitCode);
  } else console.log(renderReceiptText(receipt, { top }));
  if (flags.ci) {
    const failures = receiptFailures(receipt, { allowUnproven: Boolean(flags.allowUnproven), allowGateChanges: Boolean(flags.allowGateChanges) });
    for (const line of failures) process.stderr.write(`mirofy receipt: --ci: ${line}${NEWLINE}`);
    process.exitCode = failures.length ? 1 : 0;
  }
}

const GATE_USAGE = [
  '[directory] [--staged | --range base..head] [--body file|-] [--claims file|-] [--policy file] [--rules path] [--baseline file | --no-baseline] [--test-pattern glob]... [--registry] [--allow-gate-changes] [--format text|json|markdown|html|sarif] [--out file] [--theme light|dark] [--lang en] [--ci] [--allow-unproven]   one verdict for a change, pass, block or unproven, under the repository\'s mirofy-gate.json read from the base side: skipped tests, removed assertions, silenced checks, loosened CI and config, look-alike or unlocked packages, new automatic triggers, hidden Unicode, protected paths, rules and claims, each cited with a fix; --registry reads npm and PyPI for new names (the only network access); --ci exits 1 on block, or unproven without --allow-unproven',
  'init [directory] [--print] [--force]   draft mirofy-gate.json from CONTRIBUTING, AGENTS.md and the pull-request template, each drafted field citing its sentence',
];

const GUARD_USAGE = [
  '--agent claude|codex|cursor|gemini|copilot|antigravity [--policy file] [--test-pattern glob]...   a coding agent\'s pre-edit and pre-shell hook: reads one event on stdin and denies it, in that agent\'s format and with the reason cited, when it would skip or focus a test, silence a check, loosen CI, a check script or a strictness setting, add an automatic trigger or hidden Unicode, touch a protected path or the gate\'s own files, delete or rewrite a test from the shell, skip git hooks, or install a package named like a well-known one; reads only the event and mirofy-gate.json from the working tree; any failure allows the event (one line on stderr) unless the policy sets guard.failClosed',
  'install --agent <agent>[,<agent>...] [--git] [--command "<how to run mirofy>"] [directory]   write the guard\'s hook entry into each agent\'s project configuration (merged: other hooks are kept), print each file written; --command defaults to "npx -y mirofy-cli@<this version>"; --git also writes a pre-push hook running the gate on each range pushed, unless one exists',
  'uninstall --agent <agent>[,<agent>...] [--git] [directory]   remove only the entries guard install wrote',
];

/**
 * A module of this build, or a thrown error when it is missing: the guard
 * must fail open, and `bundledModule` exits instead.
 */
async function guardModule(name) {
  const relative = `explain/src/${name}.mjs`;
  const found = stepCandidates(relative).find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error(`this build is missing ${relative}`);
  return import(pathToFileURL(found).href);
}

/**
 * The gate's policy in the working tree, for the guard: the event it judges
 * has not happened yet. Without --policy it is mirofy-gate.json at the
 * repository's top, wherever the hook was started; --policy is read from the
 * working directory.
 */
async function guardPolicy(given) {
  const [{ gateFileLocation }, { repositoryTop }, { POLICY_FILE, readPolicy }] = await Promise.all(
    ['gate-repo', 'git-history', 'gate-policy'].map(guardModule));
  const here = process.cwd();
  const top = repositoryTop(here);
  const location = gateFileLocation(given === undefined ? top ?? here : here, given ?? POLICY_FILE);
  const repoRoot = location.fromTop === null
    ? top ?? here
    : path.resolve(location.full, ...location.fromTop.split('/').map(() => '..'));
  let stat = null;
  try { stat = fs.lstatSync(location.full); } catch { /* no policy: the default */ }
  if (stat === null && given !== undefined) throw new Error(`there is no policy ${location.shown}`);
  // A link is never followed: the policy that judges is the file at that path.
  if (stat?.isSymbolicLink()) throw new Error(`the policy ${location.shown} is a link, which the guard does not follow`);
  const text = stat === null ? null : fs.readFileSync(location.full, 'utf8');
  const { policy, lines, source } = readPolicy(text, location.fromTop ?? location.shown);
  return { policy, lines, repoRoot, policyFile: source === 'default' ? null : location.fromTop ?? location.shown };
}

/** The most a hook event on stdin may hold. */
const MAX_GUARD_EVENT_BYTES = 32 * 1024 * 1024;

/** The hook event on stdin, refused as soon as it passes the limit. */
async function guardEventText() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > MAX_GUARD_EVENT_BYTES) {
      process.stdin.destroy();
      throw new Error(`the event is over the ${MAX_GUARD_EVENT_BYTES}-byte limit`);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** A directory by its canonical name, or null when it is not there. */
function canonicalDirectory(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return null;
  try { return fs.realpathSync.native(dir); } catch { return null; }
}

/**
 * A file path with its directory spelled canonically: the nearest directory
 * that exists is made canonical and the rest added back. The file itself is
 * never resolved, so a link is judged by its own path.
 */
function canonicalFile(file, cwd) {
  if (typeof file !== 'string' || !file || file.includes('\0')) return file;
  const full = path.resolve(typeof cwd === 'string' && path.isAbsolute(cwd) ? cwd : process.cwd(), file);
  const rest = [path.basename(full)];
  for (let dir = path.dirname(full); ; dir = path.dirname(dir)) {
    const canonical = canonicalDirectory(dir);
    if (canonical !== null) return path.join(canonical, ...rest);
    if (path.dirname(dir) === dir) return full;
    rest.unshift(path.basename(dir));
  }
}

/**
 * `mirofy guard --agent <x>`: one hook event on stdin, allowed (no output) or
 * denied in the agent's own format, always with exit 0. Any failure, a bad
 * argument or a missing module included, allows the event and says why in
 * one line on stderr, unless the policy could be read and sets
 * guard.failClosed, when it denies with that reason.
 */
async function commandGuard(argv) {
  if (argv[0] === 'install' || argv[0] === 'uninstall') {
    await commandGuardInstall(argv[0], argv.slice(1));
    return;
  }
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(`Usage:${NEWLINE}${GUARD_USAGE.map((line) => `  ${SELF} guard ${line}`).join(NEWLINE)}`);
    return;
  }
  process.exitCode = 0;
  // One line, quoted as JSON quotes it, with DEL and the C1 controls escaped too.
  const oneLine = (text) => JSON.stringify(String(text).split(/\r?\n/)[0]).slice(1, -1)
    .replace(/[\u007f-\u009f]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
  const say = (line) => process.stderr.write(`mirofy guard: ${line}${NEWLINE}`);
  let failClosed = false;
  let camelCase = false;
  let deny = null;
  try {
    // A hook that exits 2 denies every event, so a bad argument allows instead.
    const flags = {};
    const testPatterns = [];
    for (let i = 0; i < argv.length; i += 1) {
      const value = argv[i];
      if (value === '--agent' || value === '--policy' || value === '--test-pattern') {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) throw new Error(`${value} needs a value`);
        if (value === '--test-pattern') testPatterns.push(next); else flags[value.slice(2)] = next;
        i += 1;
        continue;
      }
      throw new Error(`unknown argument ${value}; see ${SELF} guard --help`);
    }
    const [{ AGENTS, GUARD_HOOK_FILES, holdsGuardEntry, readEvents, denyOutput }, { guardDecision, guardReasonText, repoRelative }] = await Promise.all(
      ['guard-agents', 'guard'].map(guardModule));
    if (!AGENTS.includes(flags.agent)) throw new Error(`--agent must be one of ${AGENTS.join(', ')}`);
    const { agent } = flags;
    deny = (text) => {
      const answer = denyOutput(agent, text, { camelCase });
      process.stdout.write(answer.stdout);
      process.exitCode = answer.exitCode;
    };
    const raw = await guardEventText();
    const { policy, lines, repoRoot, policyFile } = await guardPolicy(flags.policy);
    failClosed = policy.guard.failClosed === true;
    const events = readEvents(agent, raw);
    camelCase = events.some((event) => event.camelCase === true);
    if (events.every((event) => event.action === 'other')) {
      const tool = events[0]?.tool;
      const what = `an event it does not read${tool ? ` (tool "${oneLine(tool)}")` : ''}`;
      if (failClosed) deny(`Mirofy guard: denied ${what}, because the policy sets guard.failClosed.`);
      else say(`allowed ${what}`);
      return;
    }
    // Other names for the directories in play (a junction, a linked checkout, /var and /private/var), by their canonical ones.
    const aliases = [];
    for (const dir of new Set([process.cwd(), process.env.PWD, ...events.map((event) => event.cwd)])) {
      const canonical = canonicalDirectory(dir);
      if (canonical !== null && canonical !== dir) aliases.push([dir, canonical]);
    }
    // A file in the repository as it is at that path: never through a link, never a directory, never over the limit.
    const fileText = (rel) => {
      if (rel === null || throughLink(repoRoot, rel)) return null;
      const full = path.join(repoRoot, ...rel.split('/'));
      let stat;
      try { stat = fs.lstatSync(full); } catch { return null; }
      if (!stat.isFile() || stat.size > MAX_GUARD_EVENT_BYTES) return null;
      try { return fs.readFileSync(full, 'utf8'); } catch { return null; }
    };
    // Each agent's hook file that holds the guard's own entry: the guard protects it, so an agent cannot switch the guard off.
    const hookFiles = Object.entries(GUARD_HOOK_FILES).filter(([name, file]) => holdsGuardEntry(name, fileText(file))).map(([, file]) => file);
    const judged = events.map((event) => {
      if (event.action !== 'write' && event.action !== 'edit' && event.action !== 'delete') return event;
      const named = { ...event, path: canonicalFile(event.path, event.cwd),
        ...(event.from != null ? { from: canonicalFile(event.from, event.cwd) } : {}) };
      if (named.action === 'delete') return named;
      const rel = repoRelative(named.path, named.cwd ?? repoRoot, repoRoot, aliases);
      const current = fileText(rel);
      if (current === null) return named;
      // A Write over a file that exists is judged on what it adds.
      if (named.action === 'write') return { ...named, before: current };
      // An Edit whose old text is in the file exactly once cites the file's lines.
      if (typeof named.old !== 'string' || !named.old) return named;
      const first = current.indexOf(named.old);
      if (first < 0 || current.indexOf(named.old, first + 1) >= 0) return named;
      return { ...named, lineOffset: current.slice(0, first).split('\n').length - 1 };
    });
    const { decision, reasons } = guardDecision({ policy, events: judged, repoRoot, testPatterns, lines, policyFile, aliases, hookFiles });
    if (decision === 'deny') deny(guardReasonText(reasons));
  } catch (error) {
    const first = oneLine(error?.message ?? error);
    if (failClosed && deny) deny(`Mirofy guard: denied because the guard failed: ${first}`);
    else say(`allowed because the guard failed: ${first}`);
  }
}

const PRE_PUSH_MARK = '# Written by mirofy guard install --git: the gate judges what is pushed.';

/**
 * The pre-push hook `guard install --git` writes (and shows, to merge into a
 * hook that exists). POSIX sh. git passes one line per ref on stdin,
 * `<local ref> <local sha> <remote ref> <remote sha>`, and the hook judges
 * each range that is actually pushed: from the remote's sha, or, for a new
 * branch (the remote sha all zeros) or a remote sha this clone has not
 * fetched, from where the pushed commit leaves the remote's default branch.
 * A deletion pushes nothing and is skipped.
 */
function prePushHook(runner) {
  const text = ['#!/bin/sh', PRE_PUSH_MARK,
    '# git passes one line per ref: <local ref> <local sha> <remote ref> <remote sha>.',
    `run_mirofy() { ${runner} "$@"; }`,
    'remote=${1:-origin}',
    'status=0',
    '# MIROFY_ALLOW_GATE_CHANGES=1 git push: the push that lands a change to the gate\'s own files, on purpose.',
    'allow=',
    '[ "${MIROFY_ALLOW_GATE_CHANGES:-}" != 1 ] || allow=--allow-gate-changes',
    'while read -r local_ref local_sha remote_ref remote_sha; do',
    '  [ -n "$local_sha" ] || continue',
    '  # A deletion (the local sha all zeros) pushes nothing to judge.',
    '  case "$local_sha" in *[!0]*) ;; *) continue ;; esac',
    '  base=',
    '  case "$remote_sha" in',
    '    *[!0]*) git cat-file -e "$remote_sha^{commit}" 2>/dev/null && base=$remote_sha ;;',
    '  esac',
    '  if [ -z "$base" ]; then',
    '    # A new branch: judged from where it leaves the default branch.',
    '    for ref in "refs/remotes/$remote/HEAD" refs/remotes/origin/HEAD "refs/remotes/$remote/main" "refs/remotes/$remote/master" refs/heads/main refs/heads/master; do',
    '      base=$(git merge-base "$local_sha" "$ref" 2>/dev/null) && [ -n "$base" ] && break',
    '      base=',
    '    done',
    '  fi',
    '  if [ -z "$base" ]; then',
    '    echo "mirofy pre-push: no default branch to judge $local_ref from; not judged here, the pull request is" >&2',
    '    continue',
    '  fi',
    '  # Its stdin is not the list of refs the loop is reading.',
    '  run_mirofy gate --range "$base..$local_sha" --ci $allow </dev/null || status=1',
    'done',
    'exit $status', ''].join('\n');
  return { text };
}

/** The runner a pre-push hook `guard install --git` wrote was made with, or null when the text is not one. */
function prePushRunner(text) {
  const match = /^run_mirofy\(\) \{ (.*) "\$@"; \}$/m.exec(text);
  return match && prePushHook(match[1]).text === text ? match[1] : null;
}

/** Refuses a path inside `root` that passes through a link: a file is never written through one. */
function throughLink(root, relative) {
  let at = root;
  for (const part of relative.split('/')) {
    at = path.join(at, part);
    try {
      if (fs.lstatSync(at).isSymbolicLink()) return path.relative(root, at).split(path.sep).join('/');
    } catch { return null; }
  }
  return null;
}

/**
 * `mirofy guard install|uninstall`: the guard's hook entry in each agent's
 * project configuration, inside the repository only. Install merges and
 * prints each file it wrote; uninstall removes only the entries it wrote.
 */
async function commandGuardInstall(verb, argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i];
    if (value === '--git') { flags.git = true; continue; }
    if (value === '--agent' || (value === '--command' && verb === 'install')) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) fail(`guard ${verb}: ${value} needs a value.`);
      flags[value.slice(2)] = next;
      i += 1;
      continue;
    }
    if (value.startsWith('--')) fail(`guard ${verb}: unknown flag ${value}.${NEWLINE}${NEWLINE}${usage()}`);
    positional.push(value);
  }
  if (positional.length > 1) fail(`guard ${verb}: one directory at a time, not ${positional.length}.`);
  const [{ AGENTS, installSpec }, { repositoryTop, gitRunner }] = await Promise.all(
    ['guard-agents', 'git-history'].map((name) => import(bundledModule(`explain/src/${name}.mjs`))));
  const agents = String(flags.agent ?? '').split(',').map((agent) => agent.trim()).filter(Boolean);
  if (!agents.length) fail(`guard ${verb}: --agent names one or more of ${AGENTS.join(', ')}, separated by commas.`);
  for (const agent of agents) if (!AGENTS.includes(agent)) fail(`guard ${verb}: unknown agent ${JSON.stringify(agent)}; the agents are ${AGENTS.join(', ')}.`);
  // Pinned to this version, so a hook never resolves an older or newer published one.
  const runner = String(flags.command ?? `npx -y mirofy-cli@${VERSION}`).trim();
  if (/(?:^|\s)guard(?:\s|$)/.test(runner)) {
    fail(`guard install: --command is how to run Mirofy, such as "node ./bin/mirofy.mjs"; "guard --agent <agent>" is added for each agent.`);
  }
  const target = path.resolve(positional[0] ?? '.');
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) fail(`No such directory: ${target}`);
  const top = repositoryTop(target);
  if (flags.git && top === null) fail(`guard ${verb}: --git needs a git repository, and ${target} is in none.`);
  const root = top ?? target;
  const label = `mirofy guard ${verb}`;

  // Every file is planned before any is written, so a refusal leaves the repository as it was.
  const plans = [];
  const refused = [];
  for (const agent of [...new Set(agents)]) {
    try {
      const spec = installSpec(agent, { command: runner });
      const linked = throughLink(root, spec.file);
      if (linked) throw new Error(`${linked} is a link; Mirofy writes no file through a link. Add the entry to ${spec.file} by hand`);
      const full = path.join(root, ...spec.file.split('/'));
      const stat = fs.existsSync(full) ? fs.statSync(full) : null;
      if (stat?.isDirectory()) throw new Error(`${spec.file} is a directory, not a file; move it aside, or add the entry by hand`);
      const existing = stat ? fs.readFileSync(full, 'utf8') : null;
      if (verb === 'install') {
        const merged = spec.merge(existing);
        plans.push(merged === existing
          ? { agent, file: spec.file, full, done: `${spec.file} already runs the guard for ${agent}` }
          : { agent, file: spec.file, full, write: merged, done: `wrote ${spec.file} (${agent}: ${spec.command})` });
        continue;
      }
      if (existing === null) { plans.push({ agent, file: spec.file, full, done: `no ${spec.file}; nothing to remove for ${agent}` }); continue; }
      const left = spec.remove(existing);
      if (left === existing) { plans.push({ agent, file: spec.file, full, done: `${spec.file} has no guard entry for ${agent}` }); continue; }
      const rest = JSON.parse(left.replace(/^\uFEFF/, ''));
      plans.push(Object.keys(rest).every((key) => key === 'version')
        ? { agent, file: spec.file, full, unlink: true, done: `removed ${spec.file}, which held only the guard's entry` }
        : { agent, file: spec.file, full, write: left, done: `removed the guard's entry from ${spec.file}` });
    } catch (error) {
      refused.push(`${agent}: ${error.message}`);
    }
  }
  if (refused.length) {
    fail(`guard ${verb}: ${refused.join(`${NEWLINE}guard ${verb}: `)}${NEWLINE}guard ${verb}: nothing written; `
      + `${plans.map((plan) => plan.agent).join(', ') || 'no agent'} would have gone ahead.`);
  }
  const written = [];
  for (const [index, plan] of plans.entries()) {
    try {
      if (plan.unlink) fs.unlinkSync(plan.full);
      else if (plan.write !== undefined) {
        fs.mkdirSync(path.dirname(plan.full), { recursive: true });
        fs.writeFileSync(plan.full, plan.write);
      }
    } catch (error) {
      const left = plans.slice(index).map((rest) => rest.file);
      fail(`guard ${verb}: could not write ${plan.file}: ${error.message}${NEWLINE}`
        + `guard ${verb}: written: ${written.join(', ') || 'nothing'}; not written: ${left.join(', ')}.`);
    }
    if (plan.write !== undefined || plan.unlink) written.push(plan.file);
    console.log(`${label}: ${plan.done}`);
    if (verb === 'install' && plan.agent === 'codex') {
      console.log('  codex runs a project hook only once it is trusted: open /hooks in a codex session and trust this one; a changed hook must be trusted again.');
    }
  }

  if (!flags.git) return;
  const git = gitRunner(root);
  const hookFile = path.resolve(root, git(['rev-parse', '--git-path', 'hooks/pre-push']).trim());
  const common = path.resolve(root, git(['rev-parse', '--git-common-dir']).trim());
  const inside = (dir) => { const rel = path.relative(dir, hookFile); return rel && !rel.startsWith('..') && !path.isAbsolute(rel); };
  const { text } = prePushHook(runner);
  const indented = text.trimEnd().split('\n').map((row) => `  ${row}`).join(NEWLINE);
  if (verb === 'uninstall') {
    const current = fs.existsSync(hookFile) ? fs.readFileSync(hookFile, 'utf8') : null;
    if (current !== null && current.includes(PRE_PUSH_MARK) && prePushRunner(current.replace(/\r\n/g, '\n')) !== null) {
      fs.unlinkSync(hookFile);
      console.log(`${label}: removed the pre-push hook ${hookFile}`);
    } else console.log(`${label}: no pre-push hook written by guard install at ${hookFile}; nothing removed`);
    return;
  }
  if (!inside(root) && !inside(common)) {
    console.log(`${label}: git's hooks are outside this repository (core.hooksPath); nothing written. The pre-push hook it would write, to merge into yours:${NEWLINE}${indented}`);
    return;
  }
  if (fs.existsSync(hookFile)) {
    const current = fs.readFileSync(hookFile, 'utf8');
    if (current.replace(/\r\n/g, '\n') === text) console.log(`${label}: ${hookFile} already runs the gate`);
    else console.log(`${label}: a pre-push hook exists at ${hookFile}; nothing written. The pre-push hook it would write, to merge into yours:${NEWLINE}${indented}`);
    return;
  }
  fs.mkdirSync(path.dirname(hookFile), { recursive: true });
  fs.writeFileSync(hookFile, text, { mode: 0o755 });
  console.log(`${label}: wrote ${hookFile} (pre-push: ${runner} gate --range <each pushed range> --ci)`);
}

/**
 * `mirofy gate`: one verdict for one change, in this process. Everything the
 * user passed is checked before anything is read. Without --ci it reports and
 * exits 0; with --ci it exits 1 on a block, or on unproven unless
 * --allow-unproven; 2 is input it cannot read, an invalid policy included.
 */
async function commandGate(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(`Usage:${NEWLINE}${GATE_USAGE.map((line) => `  ${SELF} gate ${line}`).join(NEWLINE)}`);
    return;
  }
  if (argv[0] === 'init') {
    await commandGateInit(argv.slice(1));
    return;
  }
  const positional = [];
  const flags = { format: 'text' };
  const VALUED = new Set(['--range', '--body', '--claims', '--policy', '--rules', '--baseline', '--test-pattern', '--format', '--out',
    '--theme', '--lang']);
  const testPatterns = [];
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i];
    if (value === '--staged') { flags.staged = true; continue; }
    if (value === '--no-baseline') { flags.noBaseline = true; continue; }
    if (value === '--registry') { flags.registry = true; continue; }
    if (value === '--ci') { flags.ci = true; continue; }
    if (value === '--allow-unproven') { flags.allowUnproven = true; continue; }
    if (value === '--allow-gate-changes') { flags.allowGateChanges = true; continue; }
    if (VALUED.has(value)) {
      const next = argv[i + 1];
      // `--body -` and `--claims -` read stdin, so a lone dash is a value here.
      if (next === undefined || (next.startsWith('--') && next !== '-')) fail(`gate: ${value} needs a value.`);
      if (value === '--test-pattern') testPatterns.push(next);
      else flags[value.slice(2)] = next;
      i += 1;
      continue;
    }
    if (value.startsWith('--')) fail(`gate: unknown flag ${value}.${NEWLINE}${NEWLINE}${usage()}`);
    positional.push(value);
  }
  if (positional.length > 1) fail(`gate: one directory at a time, not ${positional.length}.`);
  if (!['text', 'json', 'markdown', 'html', 'sarif'].includes(flags.format)) {
    fail(`gate: --format must be text, json, markdown, html or sarif, not ${JSON.stringify(flags.format)}.`);
  }
  if (flags.format !== 'html') {
    for (const name of ['theme', 'lang']) if (flags[name] !== undefined) fail(`gate: --${name} only applies with --format html.`);
  } else {
    if (flags.theme !== undefined && !['light', 'dark'].includes(flags.theme)) fail('gate: --theme must be light or dark.');
    if (flags.lang !== undefined) {
      const { SUPPORTED_LOCALES } = await import('../renderers/shared/i18n.mjs');
      if (!SUPPORTED_LOCALES.includes(flags.lang)) fail(`gate: --lang must be one of ${SUPPORTED_LOCALES.join(', ')}.`);
    }
  }
  if (flags.staged && flags.range !== undefined) {
    fail('gate: --staged reads the index against HEAD and --range reads history; give one, not both.');
  }
  if (flags.baseline !== undefined && flags.noBaseline) {
    fail('gate: --baseline names a baseline and --no-baseline turns it off; give one, not both.');
  }
  if (flags.body === '-' && flags.claims === '-') fail('gate: --body - and --claims - cannot both read stdin; give one of them as a file.');
  const [{ parseRange }, { ChangeSetError }, { ClaimError }, { PolicyError }, { gateForRepository },
    { gateText, gateMarkdown, gateJson, gateSarif, gateFailures }] = await Promise.all(
    ['receipt', 'git-history', 'claims', 'gate-policy', 'gate-repo', 'gate-view']
      .map((name) => import(bundledModule(`explain/src/${name}.mjs`))));
  if (flags.range !== undefined) {
    try { parseRange(flags.range); } catch (error) { fail(`gate: ${error.message}`); }
  }
  const target = path.resolve(positional[0] ?? '.');
  if (!fs.existsSync(target)) fail(`No such directory: ${target}`);
  const outFile = flags.out !== undefined ? path.resolve(flags.out) : flags.format === 'html' ? path.resolve('gate.html') : null;
  if (outFile && fs.existsSync(outFile) && fs.statSync(outFile).isDirectory()) {
    fail(`gate: --out names a directory: ${outFile}. Name a file, such as gate.html.`);
  }
  const readInput = (value, what) => {
    try {
      return fs.readFileSync(value === '-' ? 0 : value, 'utf8');
    } catch (error) {
      return fail(`gate: could not read ${value === '-' ? `the ${what} on stdin` : `the ${what} at ${value}`}: ${error.message}`);
    }
  };
  const body = flags.body === undefined ? null : readInput(flags.body, 'pull-request text');
  let claims = null;
  if (flags.claims !== undefined) {
    const raw = readInput(flags.claims, 'claims');
    try { claims = JSON.parse(raw); } catch (error) { fail(`gate: the claims are not JSON: ${error.message}`); }
  }

  let analysed;
  try {
    analysed = await gateForRepository(target, {
      staged: Boolean(flags.staged),
      range: flags.range ?? null,
      body,
      claims,
      policyPath: flags.policy,
      rulesPath: flags.rules,
      baseline: flags.noBaseline ? false : flags.baseline,
      testPatterns,
      registry: Boolean(flags.registry),
      allowGateChanges: Boolean(flags.allowGateChanges),
    });
  } catch (error) {
    if (error instanceof PolicyError) fail(`gate: ${error.message}`);
    if (error instanceof ChangeSetError || error instanceof ClaimError) fail(`gate: ${error.message}`);
    if (error?.status === undefined && error?.stderr === undefined) throw error;
    const detail = String(error.stderr || error.message || error).split(NEWLINE)[0];
    fail(`gate: could not read the change at ${target}: ${detail}${NEWLINE}`
      + 'A change is read from git, so the directory must be a git repository with at least one commit.');
  }
  const { gate, warnings } = analysed;
  for (const warning of warnings) process.stderr.write(`mirofy gate: note: ${warning}${NEWLINE}`);
  let output;
  if (flags.format === 'json') output = gateJson(gate);
  else if (flags.format === 'markdown') output = gateMarkdown(gate);
  else if (flags.format === 'sarif') output = gateSarif(gate);
  else if (flags.format === 'html') {
    const [autorunView, view] = await Promise.all([import('../autorun/autorun-view.mjs'), import('../gate/gate-view.mjs')]);
    const css = autorunView.baseThemeCss(fs.readFileSync(path.join(skillRoot, 'assets/template.html'), 'utf8'));
    output = view.renderGateHtml({ gate, css, title: path.basename(target), locale: flags.lang ?? 'en', theme: flags.theme ?? 'light' });
  } else output = gateText(gate);
  if (outFile) {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, output.endsWith(NEWLINE) ? output : `${output}${NEWLINE}`);
    const [first] = gateText(gate).split(NEWLINE);
    console.log(`mirofy gate: ${first} -> ${outFile}`);
  } else console.log(output);
  if (flags.ci) {
    const failures = gateFailures(gate, { allowUnproven: Boolean(flags.allowUnproven) });
    for (const line of failures) process.stderr.write(`mirofy gate: --ci: ${line}${NEWLINE}`);
    process.exitCode = failures.length ? 1 : 0;
  }
}

/**
 * `mirofy gate init`: a policy drafted from the repository's own contributing
 * text, each drafted field citing the sentence it came from. It never
 * replaces a policy that exists unless --force; --print writes it to stdout.
 */
async function commandGateInit(argv) {
  const positional = [];
  const flags = {};
  for (const value of argv) {
    if (value === '--print') { flags.print = true; continue; }
    if (value === '--force') { flags.force = true; continue; }
    if (value.startsWith('--')) fail(`gate init: unknown flag ${value}.${NEWLINE}${NEWLINE}${usage()}`);
    positional.push(value);
  }
  if (positional.length > 1) fail(`gate init: one directory at a time, not ${positional.length}.`);
  const target = path.resolve(positional[0] ?? '.');
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) fail(`No such directory: ${target}`);
  const { DRAFT_SOURCES, POLICY_FILE, draftPolicy } = await import(bundledModule('explain/src/gate-policy.mjs'));
  const { inert } = await import(bundledModule('explain/src/autorun.mjs'));
  const file = path.join(target, POLICY_FILE);
  if (!flags.print && fs.existsSync(file) && !flags.force) {
    fail(`gate init: ${file} exists. Pass --force to replace it, or --print to see the draft.`);
  }
  const files = DRAFT_SOURCES.flatMap((source) => {
    try { return [{ path: source, text: fs.readFileSync(path.join(target, source), 'utf8') }]; } catch { return []; }
  });
  const { policy, drafted } = draftPolicy(files);
  const text = `${JSON.stringify(policy, null, 2)}${NEWLINE}`;
  if (flags.print) {
    process.stdout.write(text);
    return;
  }
  fs.writeFileSync(file, text);
  console.log(`mirofy gate init: wrote ${file}`);
  if (!drafted.length) console.log(`  nothing drafted: none of ${DRAFT_SOURCES.join(', ')} asks for a linked issue, a disclosure or tests`);
  for (const entry of drafted) console.log(`  ${entry.field} from ${entry.from}: ${inert(entry.sentence)}`);
}

/**
 * `mirofy autorun`: what a repository says runs by itself, and when, each line
 * cited with the commit that added it. Nothing the repository says is run;
 * `--ci` exits 1 only on hidden Unicode in an instruction file.
 */
async function commandAutorun(argv) {
  const positional = [];
  const flags = { format: 'text' };
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i];
    if (value === '--json') { json = true; continue; }
    if (value === '--ci') { flags.ci = true; continue; }
    if (value === '--no-blame') { flags.noBlame = true; continue; }
    if (value === '--out' || value === '--theme' || value === '--lang') {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) fail(`autorun: ${value} needs a value.`);
      flags[value.slice(2)] = next;
      i += 1;
      continue;
    }
    if (value === '--format') {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) fail('autorun: --format needs a value.');
      flags.format = next;
      i += 1;
      continue;
    }
    if (value.startsWith('--')) fail(`autorun: unknown flag ${value}.${NEWLINE}${NEWLINE}${usage()}`);
    positional.push(value);
  }
  if (positional.length > 1) fail(`autorun: one directory at a time, not ${positional.length}.`);
  if (json) {
    if (argv.includes('--format') && flags.format !== 'json') {
      fail(`autorun: --json and --format ${flags.format} ask for two outputs; give one (--json is --format json).`);
    }
    flags.format = 'json';
  }
  if (!['text', 'json', 'markdown', 'html'].includes(flags.format)) {
    fail(`autorun: --format must be text, json, markdown or html, not ${JSON.stringify(flags.format)}.`);
  }
  if (flags.format !== 'html') {
    for (const name of ['out', 'theme', 'lang']) if (flags[name] !== undefined) fail(`autorun: --${name} only applies with --format html.`);
  } else {
    if (flags.theme !== undefined && !['light', 'dark'].includes(flags.theme)) fail('autorun: --theme must be light or dark.');
    if (flags.lang !== undefined) {
      const { SUPPORTED_LOCALES } = await import('../renderers/shared/i18n.mjs');
      if (!SUPPORTED_LOCALES.includes(flags.lang)) fail(`autorun: --lang must be one of ${SUPPORTED_LOCALES.join(', ')}.`);
    }
  }
  const target = path.resolve(positional[0] ?? '.');
  if (!fs.existsSync(target)) fail(`No such directory: ${target}`);
  if (!fs.statSync(target).isDirectory()) fail(`autorun: not a directory: ${target}`);
  const outFile = flags.format === 'html' ? path.resolve(flags.out ?? 'autorun.html') : null;
  if (outFile && fs.existsSync(outFile) && fs.statSync(outFile).isDirectory()) {
    fail(`autorun: --out names a directory: ${outFile}. Name a file, such as autorun.html.`);
  }
  const [{ autorunForRepository }, { renderAutorunText, renderAutorunMarkdown, autorunFailures, inertJson }] = await Promise.all(
    ['autorun-repo', 'autorun-view'].map((name) => import(bundledModule(`explain/src/${name}.mjs`))));
  const { report, warnings } = await autorunForRepository(target, { blame: !flags.noBlame });
  for (const warning of warnings) process.stderr.write(`mirofy autorun: warning: ${warning}${NEWLINE}`);
  // JSON leaves a right-to-left override or a tag character as it is; inertJson writes each as a \uXXXX escape.
  if (flags.format === 'json') console.log(inertJson(report));
  else if (flags.format === 'markdown') console.log(renderAutorunMarkdown(report));
  else if (flags.format === 'html') {
    try {
      await autorunPage({ report, flags, target, outFile });
    } catch (error) {
      if (!(error instanceof DeltaFailure)) throw error;
      fail(error.message, error.exitCode);
    }
  }
  else console.log(renderAutorunText(report, { name: path.basename(target) }));
  if (flags.ci) {
    const failures = autorunFailures(report);
    for (const line of failures) process.stderr.write(`mirofy autorun: --ci: ${line}${NEWLINE}`);
    process.exitCode = failures.length ? 1 : 0;
  }
}

// ISO-8601 only: a date (UTC midnight), or a date and time with a zone, since a time without one would be
// read as the machine's local time. Date.parse alone also reads "2026" and "0".
const ISO_TIME = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?<zone>Z|[+-]\d{2}:\d{2})?)?$/;

/**
 * `mirofy scent`: marks that fade, from reverts. `backfill` and `tidy` write the
 * shared store; `--why` only reads it. A mark is a fact, never a gate, so
 * success is exit 0 whether or not any mark exists.
 */
async function commandScent(argv) {
  // Everything a user or a repository supplied goes through `inert` before it is printed.
  const { inert, inertJson } = await import(bundledModule('explain/src/autorun.mjs'));
  const bare = (value) => inert(value).slice(1, -1);
  const positional = [];
  const why = [];
  const flags = { format: 'text' };
  let json = false;
  let sawFormat = false;
  const value = (flag, i) => {
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) fail(`scent: ${bare(flag)} needs a value.`);
    return next;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') { json = true; continue; }
    if (arg === '--no-spread') { flags.noSpread = true; continue; }
    if (arg === '--why') { why.push(value(arg, i)); i += 1; continue; }
    if (arg === '--since' || arg === '--now') { flags[arg.slice(2)] = value(arg, i); i += 1; continue; }
    if (arg === '--format') { flags.format = value(arg, i); sawFormat = true; i += 1; continue; }
    if (arg.startsWith('--')) fail(`scent: unknown flag ${bare(arg)}.${NEWLINE}${NEWLINE}${usage()}`);
    positional.push(arg);
  }
  const sub = positional[0] === 'backfill' || positional[0] === 'tidy' ? positional.shift() : null;
  if (sub === null && why.length === 0) fail(`scent: give backfill, tidy or --why <path>.${NEWLINE}${NEWLINE}${usage()}`);
  if (sub !== null && why.length > 0) fail(`scent: --why does not go with ${sub}.`);
  if (positional.length > 1) fail(`scent: one directory at a time, not ${positional.length}.`);
  if (json) {
    if (sawFormat && flags.format !== 'json') {
      fail(`scent: --json and --format ${bare(flags.format)} ask for two outputs; give one (--json is --format json).`);
    }
    flags.format = 'json';
  }
  if (!['text', 'markdown', 'json'].includes(flags.format)) {
    fail(`scent: --format must be text, markdown or json, not ${inert(flags.format)}.`);
  }
  if (sub !== null && sawFormat && !json) fail(`scent: --format only applies to --why; ${sub} takes --json.`);
  if (flags.since !== undefined && sub !== 'backfill') fail('scent: --since only applies to backfill.');
  if (flags.now !== undefined && sub === 'backfill') fail('scent: --now does not apply to backfill.');
  if (flags.noSpread && sub !== null) fail(`scent: --no-spread only applies to --why.`);
  let now = Date.now();
  if (flags.now !== undefined) {
    const shape = ISO_TIME.exec(flags.now);
    const zoneless = shape !== null && flags.now.includes('T') && !shape.groups?.zone;
    now = shape !== null && !zoneless ? Date.parse(flags.now) : NaN;
    if (!Number.isFinite(now)) {
      fail(`scent: --now must be an ISO time, not ${inert(flags.now)}${zoneless ? '; a time needs a zone (Z or ±HH:MM)' : ''}.`);
    }
  }
  const target = path.resolve(positional[0] ?? '.');
  const typed = inert(positional[0] ?? '.');
  if (!fs.existsSync(target)) fail(`No such directory: ${typed}`);
  if (!fs.statSync(target).isDirectory()) fail(`scent: not a directory: ${typed}`);
  const [repo, view, { ScentError }, { ChangeSetError, SinceError, canonicalPath, repositoryTop }] = await Promise.all(
    ['scent-repo', 'scent-view', 'scent', 'git-history'].map((name) => import(bundledModule(`explain/src/${name}.mjs`))));
  try {
    if (sub === 'backfill') {
      const result = repo.backfill(target, flags.since === undefined ? {} : { since: flags.since });
      if (json) {
        console.log(inertJson({
          added: result.added, already: result.already,
          gaps: result.gaps.map((gap) => ({ commit: gap.commit, reason: gap.reason })), store: repo.STORE_LABEL,
        }));
        return;
      }
      console.log(`scent backfill: added ${result.added}, already ${result.already}, gaps ${result.gaps.length} (${repo.STORE_LABEL})`);
      for (const gap of result.gaps) console.log(`  gap ${inert(String(gap.commit).slice(0, 7))}: ${inert(gap.reason)}`);
      return;
    }
    if (sub === 'tidy') {
      const result = repo.tidyStore(target, { now });
      if (json) console.log(inertJson({ kept: result.kept, removed: result.removed, gaps: result.gaps, store: repo.STORE_LABEL }));
      else console.log(`scent tidy: kept ${result.kept}, removed ${result.removed}, gaps ${result.gaps}`);
      return;
    }
    // Each path is taken from where the command was run, then made relative to the repository top.
    const top = repositoryTop(target);
    const paths = why.map((given) => {
      if (top === null) return given;
      const relative = path.relative(top, canonicalPath(path.resolve(process.cwd(), given)));
      return relative === '' || relative.startsWith('..') || path.isAbsolute(relative) ? given : relative.split(path.sep).join('/');
    });
    const result = await repo.smell(target, paths, { now, spread: !flags.noSpread });
    if (flags.format === 'json') console.log(view.scentJsonText(result));
    else if (flags.format === 'markdown') console.log(view.scentMarkdown(result));
    else console.log(view.scentText(result));
  } catch (error) {
    if (error instanceof SinceError) fail(`scent: ${bare(error.message)}`);
    if (error instanceof ScentError || error instanceof ChangeSetError) fail(`scent: ${bare(error.message)}`);
    // Anything else is one line, never a stack.
    fail(`scent: could not finish: ${bare(String(error?.stderr || error?.message || error).split(NEWLINE)[0])}`);
  }
}

/**
 * The autorun page as a string: what `autorun --format html` writes and what
 * `mirofy mcp` shows in a host that supports MCP Apps. Prints nothing.
 *
 * @param {{report: object, flags: {lang?: string, theme?: string}, target: string}} input
 * @returns {Promise<string>}
 */
async function buildAutorunPage({ report, flags, target }) {
  const view = await import('../autorun/autorun-view.mjs');
  const css = view.baseThemeCss(fs.readFileSync(path.join(skillRoot, 'assets/template.html'), 'utf8'));
  return view.renderAutorunHtml({ report, css, title: path.basename(target), locale: flags.lang ?? 'en', theme: flags.theme ?? 'light' });
}

/**
 * `autorun --format html`: the autorun map as one offline page. The render is
 * synchronous, so, as `receiptPage` does, a signal is recorded and the page is
 * written only after the loop has turned twice with none recorded.
 *
 * @param {{report: object, flags: object, target: string, outFile: string}} input
 */
async function autorunPage({ report, flags, target, outFile }) {
  /** @type {NodeJS.Signals | null} */
  let caught = null;
  const interrupted = (/** @type {NodeJS.Signals} */ signal) => { caught = signal; };
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', interrupted);
  try {
    const page = await buildAutorunPage({ report, flags, target });
    for (let turn = 0; turn < 2; turn += 1) await new Promise((resolve) => setImmediate(resolve));
    if (caught) throw deltaInterruption({ signal: caught, status: null }, 'building the autorun page', 'autorun');
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, page);
    const lanes = new Set(report.entries.map((entry) => entry.lane)).size;
    console.log(`mirofy autorun: ${report.entries.length} trigger(s) in ${lanes} lane(s), ${report.unicode.length} hidden Unicode -> ${outFile}`);
  } finally {
    process.removeListener('SIGINT', interrupted);
    process.removeListener('SIGTERM', interrupted);
  }
}

/** The part of a receipt's delta its page draws: nothing when the architecture did not change. */
function receiptDrawn(receipt, flags, { selectDrawn, deltaChanged }) {
  const budget = flags.budget ?? 24;
  // An unchanged architecture is not drawn: a picture of it says nothing about the change.
  return deltaChanged(receipt.delta) ? selectDrawn(receipt.delta, { budget }) : { budget, nodes: [], edges: [], omitted: [] };
}

/**
 * The receipt page as a string, its delta drawn exactly as `delta` draws it:
 * what `receipt --format html` writes and what `mirofy mcp` shows in a host
 * that supports MCP Apps. The diagram is rendered in a scratch directory that
 * is always removed. Prints nothing to stdout; throws DeltaFailure when the
 * render fails.
 *
 * @param {{receipt: object, flags: {lang?: string, theme?: string, budget?: number}, target: string, selectDrawn: Function,
 *   deltaChanged: Function, viewToDocument: Function, safeId: Function}} input
 * @returns {Promise<string>}
 */
async function buildReceiptPage({ receipt, flags, target, selectDrawn, deltaChanged, viewToDocument, safeId }) {
  const [deltaView, view] = await Promise.all([import('../delta/repository-delta-view.mjs'), import('../receipt/receipt-view.mjs')]);
  const { delta } = receipt;
  const locale = flags.lang ?? 'en';
  const drawn = receiptDrawn(receipt, flags, { selectDrawn, deltaChanged });
  const repository = delta.repository ?? await originWithoutCredentials(target).catch(() => null);
  const title = repository ? repository.replace(/\.git$/, '').split(/[/:]/).filter(Boolean).pop() : path.basename(target);
  let svg = null;
  let css = '';
  let preset = 'classic';
  let ids = { nodeIds: new Map(), edgeIds: new Map() };
  let scratch = null;
  try {
    if (drawn.nodes.length) {
      scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-receipt-')));
      const made = deltaView.deltaDocument(delta, drawn, { viewToDocument, safeId, title, locale });
      ids = { nodeIds: made.nodeIds, edgeIds: made.edgeIds };
      const documentFile = path.join(scratch, 'receipt.architecture.json');
      const artifactFile = path.join(scratch, 'receipt.html');
      fs.writeFileSync(documentFile, JSON.stringify(made.document));
      const rendered = runNode([rendererPath('architecture'), documentFile, artifactFile], { stdio: ['ignore', 'pipe', 'pipe'] });
      const interruption = deltaInterruption(rendered, 'rendering the receipt diagram', 'receipt');
      if (interruption) throw interruption;
      if (rendered.status !== 0) {
        throw new DeltaFailure(`receipt: the receipt diagram did not render.\n${String(rendered.stderr || rendered.stdout || '').trim().slice(0, 2000)}`, 1);
      }
      const artifact = fs.readFileSync(artifactFile, 'utf8');
      const drawing = artifact.match(/<svg viewBox="0 0 [^"]+" role="graphics-document"[\s\S]*?<\/svg>/)?.[0];
      if (!drawing) throw new DeltaFailure('receipt: the rendered receipt diagram holds no diagram svg.', 1);
      css = [...artifact.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((match) => match[1]).join('\n');
      preset = /<html[^>]*\sdata-preset="([^"]*)"/.exec(artifact)?.[1] ?? 'classic';
      svg = deltaView.annotateDeltaSvg(drawing, delta, ids, { locale });
    }
    return view.renderReceiptHtml({
      receipt, drawn, svg, css, ...ids, title, locale, theme: flags.theme ?? 'light', preset,
    });
  } finally {
    if (scratch) removeDeltaScratch(scratch, 'receipt');
  }
}

/**
 * `receipt --format html`: the receipt as one offline page (buildReceiptPage).
 * Nothing is drawn when the architecture did not change: the page says so and
 * still holds every table. Throws DeltaFailure (exit 1) when the render fails;
 * no page is written then.
 *
 * @param {{receipt: object, flags: object, target: string, outFile: string, selectDrawn: Function, deltaChanged: Function,
 *   viewToDocument: Function, safeId: Function}} input
 */
async function receiptPage({ receipt, flags, target, outFile, selectDrawn, deltaChanged, viewToDocument, safeId }) {
  // As lanesPage: the render is synchronous, so a signal is recorded, and
  // the page is written only after the loop has turned with none recorded.
  /** @type {NodeJS.Signals | null} */
  let caught = null;
  const interrupted = (/** @type {NodeJS.Signals} */ signal) => { caught = signal; };
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', interrupted);
  try {
    const page = await buildReceiptPage({ receipt, flags, target, selectDrawn, deltaChanged, viewToDocument, safeId });
    for (let turn = 0; turn < 2; turn += 1) await new Promise((resolve) => setImmediate(resolve));
    if (caught) throw deltaInterruption({ signal: caught, status: null }, 'building the receipt page', 'receipt');
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, page);
    const files = receipt.change?.files ?? {};
    const drawn = receiptDrawn(receipt, flags, { selectDrawn, deltaChanged });
    console.log(`mirofy receipt: ${files.changed ?? 0} changed file(s), ${drawn.nodes.length} component(s) drawn -> ${outFile}`);
  } finally {
    process.removeListener('SIGINT', interrupted);
    process.removeListener('SIGTERM', interrupted);
  }
}

async function commandLanes(argv) {
  const refs = [];
  const scopes = [];
  const flags = { format: 'text' };
  const VALUED = new Set(['--repo', '--base', '--scope', '--format', '--prove', '--setup', '--share', '--timeout', '--test-pattern',
    '--out', '--budget', '--theme', '--lang']);
  const share = [];
  const testPatterns = [];
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i];
    if (value === '--json') { json = true; continue; }
    if (value === '--ci') { flags.ci = true; continue; }
    if (VALUED.has(value)) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) fail(`lanes: ${value} needs a value.`);
      if (value === '--scope') {
        const at = next.indexOf('=');
        const globs = at < 1 ? [] : next.slice(at + 1).split(',').map((glob) => glob.trim()).filter(Boolean);
        if (!globs.length) fail(`lanes: --scope wants name=glob[,glob], not ${JSON.stringify(next)}.`);
        scopes.push({ name: next.slice(0, at), globs });
      } else if (value === '--share') share.push(next);
      else if (value === '--test-pattern') testPatterns.push(next);
      else flags[value.slice(2)] = next;
      i += 1;
      continue;
    }
    if (value.startsWith('--')) fail(`lanes: unknown flag ${value}.${NEWLINE}${NEWLINE}${usage()}`);
    refs.push(value);
  }
  if (!['text', 'json', 'markdown', 'html'].includes(flags.format)) {
    fail(`lanes: --format must be text, json, markdown or html, not ${JSON.stringify(flags.format)}.`);
  }
  if (json) {
    // --json is --format json; with another --format the last flag used to win
    // silently. No flag value starts with --, so an argv '--format' is the flag.
    if (argv.includes('--format') && flags.format !== 'json') {
      fail(`lanes: --json and --format ${flags.format} ask for two outputs; give one (--json is --format json).`);
    }
    flags.format = 'json';
  }
  if (flags.format !== 'html') {
    for (const name of ['out', 'budget', 'theme', 'lang']) if (flags[name] !== undefined) fail(`lanes: --${name} only applies with --format html.`);
  } else {
    if (flags.budget !== undefined) {
      const budget = /^[0-9]+$/.test(flags.budget) ? Number(flags.budget) : NaN;
      if (!Number.isInteger(budget) || budget < 2) fail('lanes: --budget must be a whole number of at least 2.');
      flags.budget = budget;
    }
    if (flags.theme !== undefined && !['light', 'dark'].includes(flags.theme)) fail('lanes: --theme must be light or dark.');
    if (flags.lang !== undefined) {
      const { SUPPORTED_LOCALES } = await import('../renderers/shared/i18n.mjs');
      if (!SUPPORTED_LOCALES.includes(flags.lang)) fail(`lanes: --lang must be one of ${SUPPORTED_LOCALES.join(', ')}.`);
    }
  }
  if (flags.prove === undefined) {
    for (const name of ['setup', 'timeout']) if (flags[name] !== undefined) fail(`lanes: --${name} only applies with --prove.`);
    if (share.length) fail('lanes: --share only applies with --prove.');
  } else if (!flags.prove.trim()) fail('lanes: --prove needs a command to run.');
  let timeoutSeconds;
  if (flags.timeout !== undefined) {
    timeoutSeconds = /^[0-9]+$/.test(flags.timeout) ? Number(flags.timeout) : 0;
    if (!(timeoutSeconds > 0)) fail(`lanes: --timeout wants a positive whole number of seconds, not ${JSON.stringify(flags.timeout)}.`);
  }
  const prove = flags.prove === undefined ? null : { command: flags.prove, setup: flags.setup ?? null, share, timeoutSeconds };
  const target = path.resolve(flags.repo ?? '.');
  if (!fs.existsSync(target)) fail(`No such directory: ${target}`);
  if (flags.format === 'html') {
    const outTarget = path.resolve(flags.out ?? 'lanes.html');
    if (fs.existsSync(outTarget) && fs.statSync(outTarget).isDirectory()) {
      fail(`lanes: --out names a directory: ${outTarget}. Name a file, such as lanes.html.`);
    }
  }

  const { lanesForRepository, checkLaneGlobs } = await import(bundledModule('explain/src/lanes-repo.mjs'));
  // Every glob is compiled once here, so an overlong one is refused before the scan.
  try { checkLaneGlobs([...scopes.flatMap((scope) => scope.globs), ...testPatterns]); } catch (error) { fail(`lanes: ${error.message}`); }
  const { ChangeSetError } = await import(bundledModule('explain/src/git-history.mjs'));
  const { renderLanesText, renderLanesMarkdown, headline } = await import(bundledModule('explain/src/lanes-view.mjs'));
  let analysed;
  try {
    analysed = await lanesForRepository(target, { refs, scopes, base: flags.base, prove, testPatterns });
  } catch (error) {
    if (error instanceof ChangeSetError || error instanceof TypeError) fail(`lanes: ${error.message}`);
    const detail = String(error.stderr || error.message || error).split(NEWLINE)[0];
    fail(`lanes: could not read the repository at ${target}: ${detail}${NEWLINE}`
      + 'Lanes are read from git, so the directory must be a git repository with at least one commit.');
  }
  const { report, warnings } = analysed;
  for (const warning of warnings) process.stderr.write(`mirofy lanes: warning: ${warning}${NEWLINE}`);
  if (flags.format === 'json') console.log(JSON.stringify(report, null, 2));
  else if (flags.format === 'markdown') console.log(renderLanesMarkdown(report));
  else if (flags.format === 'html') {
    let failure = null;
    try {
      await lanesPage({ analysed, given: refs.length ? refs : scopes.map((scope) => scope.name), flags, target, headline });
    } catch (error) {
      if (!(error instanceof DeltaFailure)) throw error;
      failure = error;
    }
    if (failure) fail(failure.message, failure.exitCode);
  } else console.log(renderLanesText(report));
  if (flags.ci && report.pairs.some((pair) => pair.verdict === 'conflict' || pair.verdict === 'breaks-together')) {
    process.exitCode = 1;
  }
}

/**
 * The lanes page as a string: the base architecture, each lane lettered in
 * the order given, the diagram rendered exactly as `delta`'s. What
 * `lanes --format html` writes and what `mirofy mcp` shows in a host that
 * supports MCP Apps. The diagram is rendered in a scratch directory that is
 * always removed. Prints nothing to stdout; throws DeltaFailure when the
 * render fails.
 *
 * @param {{analysed: {report: object, warnings: string[], drawing: object}, given: string[],
 *   flags: {lang?: string, theme?: string, budget?: number}, target: string}} input
 * @returns {Promise<string>}
 */
async function buildLanesPage({ analysed, given, flags, target }) {
  const { report, warnings, drawing } = analysed;
  const [{ selectLanesDrawn, laneKeys }, { viewToDocument, safeId }, view] = await Promise.all([
    import(bundledModule('explain/src/lanes-map.mjs')),
    import(bundledModule('layout/src/document.mjs')),
    import('../lanes/lanes-map-view.mjs'),
  ]);
  const locale = flags.lang ?? 'en';
  const drawn = selectLanesDrawn(drawing, report, { budget: flags.budget ?? 24 });
  const keys = drawing.keys ?? laneKeys(given);
  const repository = await originWithoutCredentials(target).catch(() => null);
  const title = repository ? repository.replace(/\.git$/, '').split(/[/:]/).filter(Boolean).pop() : path.basename(target);
  let svg = null;
  let css = '';
  let preset = 'classic';
  let scratch = null;
  try {
    if (drawn.nodes.length) {
      scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-lanes-map-')));
      const made = view.lanesDocument(drawn, { viewToDocument, safeId, title, locale });
      const documentFile = path.join(scratch, 'lanes.architecture.json');
      const artifactFile = path.join(scratch, 'lanes.html');
      fs.writeFileSync(documentFile, JSON.stringify(made.document));
      const rendered = runNode([rendererPath('architecture'), documentFile, artifactFile], { stdio: ['ignore', 'pipe', 'pipe'] });
      const interruption = deltaInterruption(rendered, 'rendering the lanes diagram', 'lanes');
      if (interruption) throw interruption;
      if (rendered.status !== 0) {
        throw new DeltaFailure(`lanes: the lanes diagram did not render.\n${String(rendered.stderr || rendered.stdout || '').trim().slice(0, 2000)}`, 1);
      }
      const artifact = fs.readFileSync(artifactFile, 'utf8');
      const drawing_ = artifact.match(/<svg viewBox="0 0 [^"]+" role="graphics-document"[\s\S]*?<\/svg>/)?.[0];
      if (!drawing_) throw new DeltaFailure('lanes: the rendered lanes diagram holds no diagram svg.', 1);
      css = [...artifact.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((match) => match[1]).join('\n');
      preset = /<html[^>]*\sdata-preset="([^"]*)"/.exec(artifact)?.[1] ?? 'classic';
      svg = view.annotateLanesSvg(drawing_, drawn, keys, made, { locale });
    }
    return view.renderLanesHtml({
      report, drawn, keys, svg, css, title, locale, theme: flags.theme ?? 'light', preset, repository, warnings,
    });
  } finally {
    if (scratch) removeDeltaScratch(scratch, 'lanes');
  }
}

/**
 * `lanes --format html`: the lanes page (buildLanesPage) written to --out.
 * Throws DeltaFailure (exit 1) when the render fails; no page is written then.
 *
 * @param {{analysed: {report: object, warnings: string[], drawing: object}, given: string[], flags: object, target: string, headline: (report: object) => string}} input
 */
async function lanesPage({ analysed, given, flags, target, headline }) {
  const outFile = path.resolve(flags.out ?? 'lanes.html');
  // Everything the page build does runs synchronously, the render included
  // (spawnSync), so a signal sent to this process waits until the event loop
  // turns; a handler that exits can never run, and `finally` removed it, so the
  // page was written and the run exited 0. The handler records the signal
  // instead, and the page is written only after the loop has turned with none recorded.
  /** @type {NodeJS.Signals | null} */
  let caught = null;
  const interrupted = (/** @type {NodeJS.Signals} */ signal) => { caught = signal; };
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', interrupted);
  try {
    const page = await buildLanesPage({ analysed, given, flags, target });
    // Two turns: the first may run before this turn's poll has read the
    // signal; the second runs only after a whole poll phase.
    for (let turn = 0; turn < 2; turn += 1) await new Promise((resolve) => setImmediate(resolve));
    if (caught) throw deltaInterruption({ signal: caught, status: null }, 'building the lanes page', 'lanes');
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, page);
    console.log(`mirofy lanes: ${headline(analysed.report)} -> ${outFile}`);
  } finally {
    process.removeListener('SIGINT', interrupted);
    process.removeListener('SIGTERM', interrupted);
  }
}

if (registry === null && command !== 'doctor') {
  fail(`Mirofy is installed incompletely: renderers/shared/diagram-types.mjs, the diagram-type registry, `
    + `is missing, so no diagram type can be recognised. Run "${SELF} doctor" to list what else is missing, `
    + 'then reinstall.', 1);
}

switch (command) {
  case undefined:
  case '-h':
  case '--help':
  case 'help':
    console.log(usage());
    break;
  case 'map':
    commandMap(args);
    break;
  case 'tree':
    await commandTree(args);
    break;
  case 'class':
    await commandClass(args);
    break;
  case 'erd':
    await commandErd(args);
    break;
  case 'render':
    commandRender(args);
    break;
  case 'compare':
    await commandCompare(args);
    break;
  case 'deliver':
    await commandDeliver(args);
    break;
  case 'preview':
    await commandPreview(args);
    break;
  case 'validate':
    commandValidate(args);
    break;
  case 'inspect':
    commandValidate([...args, '--layout-json']);
    break;
  case 'mcp':
    await commandMcp(args);
    break;
  case 'explain':
    commandExplainTool('explain', args);
    break;
  case 'assert':
    commandExplainTool('assert', args);
    break;
  case 'claims':
    await commandClaims(args);
    break;
  case 'verify':
    await commandVerify(args);
    break;
  case 'timeline':
    commandExplainTool('timeline', args);
    break;
  case 'hotspots':
    await commandHotspots(args);
    break;
  case 'impact':
    await commandImpact(args);
    break;
  case 'lanes':
    await commandLanes(args);
    break;
  case 'receipt':
    await commandReceipt(args);
    break;
  case 'gate':
    await commandGate(args);
    break;
  case 'guard':
    await commandGuard(args);
    break;
  case 'autorun':
    await commandAutorun(args);
    break;
  case 'scent':
    await commandScent(args);
    break;
  case 'drift':
    // Takes two explicit graph paths and reads no scan of its own, so it has
    // no repository to be rooted in.
    commandExplainTool('drift', args, { root: false });
    break;
  case 'delta':
    await commandDelta(args);
    break;
  case 'check':
    commandCheck(args);
    break;
  case 'visual-check':
    await commandVisualCheck(args);
    break;
  case 'guide':
    await commandGuide(args);
    break;
  case 'brands':
    await commandBrands(args);
    break;
  case 'examples':
    commandExamples();
    break;
  case 'doctor':
    await commandDoctor();
    break;
  case 'demo':
    commandDemo(args);
    break;
  case 'init':
    await commandInit(args);
    break;
  case 'import':
    await commandImport(args);
    break;
  case 'repair':
    await commandRepair(args);
    break;
  default:
    fail(`Unknown command "${command}".\n\n${usage()}`);
}
