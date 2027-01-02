// @ts-check
// Runs before `npm publish`, from packages/core's prepublishOnly.
//
// A published version cannot be taken back. npm allows an unpublish for 72
// hours and then the version number is spent forever, so the cost of shipping
// something broken is not "fix it and republish" — it is a bad 0.1.0 that
// people install for as long as the package exists.
//
// So this refuses to publish unless the whole gate passes, the working tree is
// clean, and the tarball actually runs when installed. It is deliberately
// slower than a publish would otherwise be. That is the trade.

import { npmCli } from './lib/npm-cli.mjs';
import { execFileSync, execSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const corePath = path.join(repoRoot, 'packages/core');

// npmCli lives in scripts/lib/npm-cli.mjs -- check-audit.mjs needs the same
// resolver, and two copies of it would drift.

/** @param {string[]} argv @param {object} options */
function runNpm(argv, options) {
  const cli = npmCli();
  if (cli) return execFileSync(process.execPath, [cli, ...argv], options);
  // No entry point found. On POSIX `npm` is an ordinary executable and this
  // works; on Windows it will not, and saying so beats a bare EINVAL.
  if (process.platform === 'win32') {
    refuse('could not locate npm-cli.js, and Windows will not spawn npm.cmd directly. '
      + 'Run this through `npm publish` rather than by hand.');
  }
  return execFileSync('npm', argv, options);
}

/** @param {string} step */
function say(step) {
  console.log(`prepublish: ${step}`);
}

/** @param {string} message */
function refuse(message) {
  console.error(`\nprepublish: REFUSED — ${message}`);
  console.error('Nothing was published.');
  process.exit(1);
}

// ---------------------------------------------------------------------------
// 1. The working tree
// ---------------------------------------------------------------------------
// A publish from a dirty tree ships bytes that exist on one machine. Whatever
// goes to npm should be recoverable from a commit, or the provenance the rest
// of this project is built on stops at its own front door.
say('checking the working tree is clean');
let head = null;
try {
  const dirty = execFileSync('git', ['status', '--porcelain'], {
    cwd: repoRoot, encoding: 'utf8',
  }).trim();
  if (dirty) {
    refuse(`the working tree has uncommitted changes:\n${dirty.split('\n').slice(0, 10).join('\n')}`);
  }
  head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
} catch (error) {
  if (head === null && !/not a git repository/i.test(String(error.message))) throw error;
  say('  no git repository — skipped');
}
if (head) say(`  clean at ${head.slice(0, 12)}`);

// ---------------------------------------------------------------------------
// 2. The gate
// ---------------------------------------------------------------------------
say('running the full check (this takes a few minutes)');
try {
  // Capture BOTH streams. Only stderr was kept, and every check here reports
  // its failures on stdout -- so a refusal printed "npm run check failed:"
  // followed by nothing, on a release job, where nobody can rerun it locally
  // to find out. A gate that blocks a release without saying why is half a gate.
  execSync('npm run check', { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'] });
} catch (error) {
  const output = `${String(error.stdout || '')}${String(error.stderr || '')}`;
  refuse(`\`npm run check\` failed:
${output.slice(-4000) || '(the check produced no output at all)'}`);
}
say('  passed');

// ---------------------------------------------------------------------------
// 3. The tarball, installed
// ---------------------------------------------------------------------------
// `files` decides what ships, and an allowlist is exactly the kind of thing
// that silently loses an entry. Packing it and running the result is the only
// check that cannot be fooled by the source tree still being on disk.
say('packing and installing the tarball into a clean directory');
const NEWLINE = String.fromCharCode(10);
// Rebuild the bundled pipeline before packing, ALWAYS. prepublishOnly runs
// build-pipeline first, so npm publish was fine -- but running this guard
// directly tested whatever copy happened to be on disk. It sat one fix behind
// and reported a defect that had already been repaired, which is the friendlier
// half of the failure mode; the other half is a guard passing on a stale bundle
// and blessing a tarball nobody built.
say('rebuilding the bundled pipeline so the tarball under test is the current one');
execFileSync(process.execPath, [path.join(repoRoot, 'scripts/build-pipeline.mjs')],
  { stdio: ['ignore', 'ignore', 'inherit'] });

const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-prepublish-'));
try {
  const packed = runNpm( ['pack', '--pack-destination', probe], {
    cwd: corePath, encoding: 'utf8',
  }).trim().split('\n').pop();
  const tarball = path.join(probe, String(packed));
  if (!fs.existsSync(tarball)) refuse(`npm pack reported ${packed} but wrote nothing`);

  fs.writeFileSync(path.join(probe, 'package.json'), '{"name":"probe","private":true}\n');
  runNpm( ['install', '--no-audit', '--no-fund', tarball], {
    cwd: probe, encoding: 'utf8', stdio: ['ignore', 'ignore', 'pipe'],
  });

  // Read from the manifest rather than written down: the package was renamed
  // once already, when npm refused the bare name, and a hardcoded directory
  // here would have failed the probe for a reason that has nothing to do with
  // whether the tarball works.
  const packageName = JSON.parse(fs.readFileSync(path.join(corePath, 'package.json'), 'utf8')).name;
  const installed = path.join(probe, 'node_modules', packageName);
  execFileSync(process.execPath, [
    path.join(installed, 'bin/mirofy.mjs'), 'render', 'architecture',
    path.join(installed, 'examples/web-app.architecture.json'),
    path.join(probe, 'out.html'),
  ], { cwd: probe, stdio: ['ignore', 'ignore', 'pipe'] });
  if (!fs.existsSync(path.join(probe, 'out.html'))) {
    refuse('the installed package reported success but rendered nothing');
  }
  // Rendering a document that ships with the package proves the renderer. It
  // does NOT prove the thing the README opens with -- point it at a repository.
  // That path runs entirely different code, it is the reason packages/core now
  // carries a pipeline/ directory, and the first tarball built with it could
  // not lay anything out: layout imported webcola statically, webcola is a dev
  // dependency, and nothing in a render-only probe touches layout. It shipped
  // clean and would have died in the first stranger's terminal.
  //
  // So: build a throwaway repository and map it with the INSTALLED cli.
  const repo = path.join(probe, 'subject');
  fs.mkdirSync(path.join(repo, 'src/api'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'src/store'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'package.json'), '{"name":"subject","version":"0.0.0"}');
  fs.writeFileSync(path.join(repo, 'src/api/routes.mjs'),
    ["import { save } from '../store/repo.mjs';", 'export const app = () => save();', ''].join(NEWLINE));
  // One class with a supertype, so `mirofy class` below has a hierarchy to draw.
  fs.writeFileSync(path.join(repo, 'src/store/repo.mjs'),
    ['export const save = () => 1;', 'export class StoreError extends Error {}', ''].join(NEWLINE));
  // One migration with a foreign key, so `mirofy erd` below has a schema to draw.
  fs.mkdirSync(path.join(repo, 'db/migrations'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'db/migrations/001_init.sql'), [
    'CREATE TABLE accounts (id integer PRIMARY KEY);',
    'CREATE TABLE users (id integer PRIMARY KEY, account_id integer NOT NULL REFERENCES accounts (id));',
    '',
  ].join(NEWLINE));
  // `assert` needs a rule file to have anything to say. A rule that actually
  // EVALUATES on this subject is the point: a walk proving only that the
  // command can refuse its arguments would not prove it can judge one.
  fs.writeFileSync(path.join(repo, 'architecture-rules.json'), JSON.stringify({
    rules: [{ id: 'no-cycles-in-subject', kind: 'no-cycles' }],
  }));
  for (const args of [['init', '-q'], ['add', '-A'],
    ['-c', 'user.email=probe@local', '-c', 'user.name=probe', 'commit', '-qm', 'probe']]) {
    execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
  }
  execFileSync(process.execPath, [path.join(installed, 'bin/mirofy.mjs'), 'map', '.'],
    { cwd: repo, stdio: ['ignore', 'ignore', 'pipe'] });
  const mapped = path.join(repo, 'architecture.html');
  if (!fs.existsSync(mapped)) {
    refuse('the installed package could not map a repository -- `mirofy map` produced no artifact');
  }
  const model = JSON.parse(fs.readFileSync(path.join(repo, 'scan/model.json'), 'utf8'));
  const drawn = (model.components ?? []).map((component) => component.id).sort();
  if (!drawn.includes('src/api') || !drawn.includes('src/store')) {
    refuse(`the installed package mapped ${JSON.stringify(drawn)}; expected both source modules`);
  }

  // Every command the CLI ADVERTISES, run from the installed tarball.
  //
  // Rendering and mapping were the only two exercised, and `files` is an
  // allowlist: two commands shipped to the registry that died on the first
  // call with "Cannot find module", because the scripts/ helpers they spawn
  // were not in it. The gate above passed the whole time -- neither command
  // was on the path it walked.
  //
  // The advertised list is READ from the installed help text rather than
  // written down here, so adding a command to usage() without teaching this
  // guard to exercise it fails the publish instead of shipping untested.
  const cli = path.join(installed, "bin/mirofy.mjs");
  const run = (argv, cwd, input) => spawnSync(process.execPath, [cli, ...argv],
    { cwd: cwd || probe, encoding: "utf8", ...(input === undefined ? {} : { input }) });

  // A second throwaway repository for `lanes`, with two branches off one base,
  // built with fixed authors and dates. It lives under the probe, so it is
  // removed with it and nothing is left in anyone's tree. `lanes` reads the
  // branches by merging them in memory, so this walks the merge and scan path
  // of the installed package, which a one-commit repository cannot reach.
  // A directory that is not a repository, with an install script for `autorun` to read.
  const autorunDir = path.join(probe, "autorun-subject");
  fs.mkdirSync(autorunDir, { recursive: true });
  fs.writeFileSync(path.join(autorunDir, "package.json"), '{"scripts":{"postinstall":"node setup.js"}}' + NEWLINE);
  const lanesRepo = path.join(probe, "lanes-subject");
  fs.mkdirSync(path.join(lanesRepo, "src"), { recursive: true });
  const laneGit = (args, date) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args], {
    cwd: lanesRepo, stdio: "ignore",
    env: { ...process.env, GIT_AUTHOR_NAME: "probe", GIT_AUTHOR_EMAIL: "probe@local", GIT_COMMITTER_NAME: "probe",
      GIT_COMMITTER_EMAIL: "probe@local", GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  });
  const laneCommit = (files, message, date) => {
    for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(lanesRepo, file), text);
    laneGit(["add", "-A"], date);
    laneGit(["commit", "-qm", message], date);
  };
  laneGit(["init", "-q", "-b", "main"], "2026-01-01T12:00:00Z");
  laneCommit({ "package.json": '{"type":"module"}' + NEWLINE, "src/lib.mjs": "export const one = () => 1;" + NEWLINE },
    "base", "2026-01-01T12:00:00Z");
  laneGit(["checkout", "-q", "-b", "left", "main"], "2026-01-02T12:00:00Z");
  laneCommit({ "src/lib.mjs": "export const one = () => 2;" + NEWLINE }, "left", "2026-01-02T12:00:00Z");
  laneGit(["checkout", "-q", "-b", "right", "main"], "2026-01-03T12:00:00Z");
  laneCommit({ "src/use.mjs": "import { one } from './lib.mjs';" + NEWLINE + "export const two = () => one() + 1;" + NEWLINE },
    "right", "2026-01-03T12:00:00Z");
  laneGit(["checkout", "-q", "main"], "2026-01-03T12:00:00Z");

  // One commit changed and then reverted, for `scent`: backfill must find exactly one alarm.
  const scentRepo = path.join(probe, "scent-subject");
  fs.mkdirSync(scentRepo, { recursive: true });
  const scentGit = (args, date) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args], {
    cwd: scentRepo, stdio: "ignore",
    env: { ...process.env, GIT_AUTHOR_NAME: "probe", GIT_AUTHOR_EMAIL: "probe@local", GIT_COMMITTER_NAME: "probe",
      GIT_COMMITTER_EMAIL: "probe@local", GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  });
  scentGit(["init", "-q", "-b", "main"], "2026-01-01T12:00:00Z");
  fs.writeFileSync(path.join(scentRepo, "flaky.js"), "export const one = 1;" + NEWLINE);
  scentGit(["add", "-A"], "2026-01-01T12:00:00Z");
  scentGit(["commit", "-qm", "base"], "2026-01-01T12:00:00Z");
  fs.writeFileSync(path.join(scentRepo, "flaky.js"), "export const one = 2;" + NEWLINE);
  scentGit(["commit", "-qam", "change"], "2026-01-02T12:00:00Z");
  scentGit(["revert", "--no-edit", "HEAD"], "2026-01-03T12:00:00Z");

  const helpText = run(["--help"]).stdout || "";
  const advertised = new Set();
  for (const line of helpText.split(NEWLINE)) {
    // Anchored on the binary name, not on the line shape: each usage line is
    // prefixed with however the CLI was invoked -- a bare `mirofy` when
    // installed, a full script path from a checkout. Matching the prefix
    // positionally found zero commands, and the guard above refused rather
    // than walking an empty set, which is the only reason this was seen.
      const match = line.match(/mirofy(?:\.mjs|-cli)?\s+([a-z][a-z-]*)/);
    if (match) advertised.add(match[1]);
  }
  if (advertised.size < 10) {
    refuse(`could not read the command list from the installed help text `
      + `(found ${advertised.size}); the walk below would pass vacuously`);
  }

  const example = (name) => path.join(installed, "examples", name);
  const ARCH = example("web-app.architecture.json");
  // Two claims for `claims`: a cycle check the probe's model answers, and a `calls` claim, which is never checked.
  fs.writeFileSync(path.join(probe, "claims.json"), JSON.stringify([{ kind: "no-cycle" }, { kind: "calls", from: "api", to: "store" }]));
  fs.writeFileSync(path.join(probe, "d.mmd"), "graph TD" + NEWLINE + "  a-->b" + NEWLINE);
  // Two diagrams for `verify`: one arrow the subject's import proves and one drawn backwards, which
  // is contradicted; and a Mermaid file whose one arrow is proven, for --ci and the badge.
  fs.writeFileSync(path.join(probe, "arch.md"), ["# Subject", "", "```mermaid", "flowchart LR", "  api --> store", "  store --> api", "```", ""].join(NEWLINE));
  fs.writeFileSync(path.join(probe, "arch-ok.mmd"), ["flowchart LR", "  api --> store", ""].join(NEWLINE));

  // "runs" must exit 0. "resolves" may refuse its arguments -- it wants a
  // browser, a server, or a question this probe has no answer for -- but
  // must still load every module it needs to say so, which is the failure
  // this whole section exists for.
  const WALK = {
    map: { mode: "runs", argv: ["map", ".", path.join(probe, "m.html"),
      "--out", path.join(probe, "mscan"), "--quiet"], cwd: repo,
      also: [["map", ".", path.join(probe, "ma.html"), "--out", path.join(probe, "mascan"), "--quiet", "--autorun"]] },
    // Runs AFTER map, and depends on it: the model it serves is the one map
    // just wrote into probe/mscan. Its stdin is two 2026-07-28 requests, then
    // EOF, so the server answers, shuts down and exits 0 -- which exercises the
    // whole path (resolve the staged module, load a real model, speak the
    // protocol, serve the viewer page) without hanging the publish the way
    // preview would.
    mcp: { mode: "runs", argv: ["mcp",
      "--model", path.join(probe, "mscan", "model.json"),
      "--graph", path.join(probe, "mscan", "evidence-graph.json")],
      input: [{ method: "server/discover", params: {} }, { method: "resources/read", params: { uri: "ui://mirofy/viewer" } }]
        .map(({ method, params }, index) => JSON.stringify({ jsonrpc: "2.0", id: index + 1, method, params: { ...params, _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } } }))
        .join(NEWLINE) + NEWLINE,
      // discover names the version; the read must answer with the viewer page itself.
      expect: /^(?=[\s\S]*"supportedVersions":\["2026-07-28"\])(?=[\s\S]*"id":2,"result":\{"resultType":"complete","contents":\[\{"uri":"ui:\/\/mirofy\/viewer","mimeType":"text\/html;profile=mcp-app","text":"<!DOCTYPE html>)/ },
    // The four evidence commands, run from INSIDE the mapped subject with no
    // explicit paths. That is deliberate: each one defaults its model, graph
    // and rules against the working directory, and every one of them used to
    // default against its own installation instead -- which is precisely how
    // all four shipped unreachable. Passing --model here would walk past the
    // bug this walk exists to catch.
    explain: { mode: "runs", argv: ["explain", "summary"], cwd: repo },
    // Then the baseline and SARIF paths, from the same installed copy: write
    // a baseline, check against it, and print SARIF. Each must load its
    // modules from the staged pipeline and exit 0 over the probe's model.
    assert: { mode: "runs", argv: ["assert", "--allow-unproven"], cwd: repo, also: [
      ["assert", "--allow-unproven", "--update-baseline", "--baseline", path.join(probe, "baseline.json")],
      ["assert", "--allow-unproven", "--baseline", path.join(probe, "baseline.json"), "--format", "sarif"],
    ] },
    timeline: { mode: "runs", argv: ["timeline"], cwd: repo },
    // Checks claims in-process, loading the claims engine, its view, the SARIF revision
    // helper and the git reader from the staged pipeline. `calls` is never checked, so it is unproven.
    claims: { mode: "runs", argv: ["claims", path.join(probe, "claims.json")], cwd: repo,
      expect: /\[UNPROVEN\] calls:api->store/, also: [
        ["claims", path.join(probe, "claims.json"), "--format", "json"],
        ["claims", path.join(probe, "claims.json"), "--format", "markdown"],
      ] },
    // Checks a diagram against the subject's working tree, scanned in place, from the installed
    // package: every output format, --ci over a diagram the code proves with the badge written,
    // and the same diagram against the scan `map` wrote into probe/mscan above.
    verify: { mode: "runs", argv: ["verify", path.join(probe, "arch.md")], cwd: repo, expect: /contradicted/, also: [
      ["verify", path.join(probe, "arch.md"), "--format", "json"],
      ["verify", path.join(probe, "arch.md"), "--format", "markdown"],
      ["verify", path.join(probe, "arch.md"), "--format", "mermaid", "--out", path.join(probe, "arch.redrawn.mmd")],
      ["verify", path.join(probe, "arch-ok.mmd"), "--ci", "--badge", path.join(probe, "arch.svg")],
      ["verify", path.join(probe, "arch.md"), "--model", path.join(probe, "mscan", "model.json"),
        "--graph", path.join(probe, "mscan", "evidence-graph.json")],
    ] },
    // Reads the probe's one-commit history and scans it in-process, loading
    // the scanner, model, layout and explain modules from the staged pipeline.
    // One commit ranks nothing, which is an answer, and exits 0.
    hotspots: { mode: "runs", argv: ["hotspots"], cwd: repo },
    // A named change set, read at the probe's one commit: the store module the
    // api imports, so the walk reaches a file and loads the rule file above.
    // `map` left outputs in the checkout, so this also takes the temporary
    // clean-checkout path a real dirty repository would.
    impact: { mode: "runs", argv: ["impact", "--files", "src/store/repo.mjs"], cwd: repo },
    // The probe has one commit, so two planned scopes read at HEAD: the api
    // owns a file that imports one the store owns. No merge exists to check.
    // The refs run is on the two-branch repository built above: right imports
    // what left changes, so the pair must be printed as coupled.
    lanes: { mode: "runs", argv: ["lanes", "left", "right", "--base", "main", "--test-pattern", "src/**/*.test.js"], cwd: lanesRepo,
      expect: /left \+ right: coupled/, alsoCwd: repo, also: [
        ["lanes", "--base", "HEAD", "--scope", "api=src/api/**", "--scope", "store=src/store/**"],
        ["lanes", "left", "right", "--repo", lanesRepo, "--base", "main", "--format", "html", "--out", path.join(probe, "lanes.html")],
      ] },
    // One receipt for one change, from the installed package: a range on the
    // two-branch repository (right adds an import, so the delta is not empty)
    // as a pull-request description, then the probe's dirty working tree (map
    // left its outputs there, untracked) and its index, which reach the
    // temporary-index and in-place scan paths. Then the page, drawn through the
    // installed renderer and written outside both repositories, and the gate's
    // own allowance, which the installed command must know.
    receipt: { mode: "runs", argv: ["receipt", "--range", "main..right", "--format", "markdown"], cwd: lanesRepo,
      expect: /<!-- mirofy:receipt -->/, alsoCwd: repo, also: [["receipt"], ["receipt", "--staged", "--format", "json"],
        ["receipt", "--allow-gate-changes", "--allow-unproven"],
        ["receipt", "--repo", lanesRepo, "--range", "main..left", "--format", "html", "--out", path.join(probe, "receipt.html")]] },
    // What a directory runs by itself, from the installed package. The subject is not a
    // repository, so this reads the files and attributes nothing; the Markdown and JSON forms
    // the --ci gate (no hidden Unicode here, so it passes) and the html map are walked too.
    autorun: { mode: "runs", argv: ["autorun", autorunDir], expect: /postinstall/,
      also: [["autorun", autorunDir, "--format", "json"], ["autorun", autorunDir, "--format", "markdown"], ["autorun", autorunDir, "--ci"],
        ["autorun", autorunDir, "--format", "html", "--out", path.join(probe, "autorun.html")]] },
    // Marks from reverts, from the installed package. One commit was changed and reverted, so backfill
    // must write exactly one alarm (the store, the lock and the git reads all work installed), and
    // --why must then show it. The other forms walk tidy, JSON and the no-spread path.
    scent: { mode: "runs", argv: ["scent", "backfill"], cwd: scentRepo, expect: /scent backfill: added 1, already 0, gaps 0/,
      also: [["scent", "--why", "flaky.js", "--now", "2026-01-04T00:00:00Z"], ["scent", "--why", "flaky.js", "--now", "2026-01-04T00:00:00Z", "--json"],
        ["scent", "--why", "flaky.js", "--no-spread", "--format", "markdown"], ["scent", "backfill"],
        ["scent", "tidy", "--now", "2026-01-04T00:00:00Z"]],
      alsoExpect: { "scent --why flaky.js --now 2026-01-04T00:00:00Z": /alarm\s+flaky\.js\s+reverted in/,
        "scent backfill": /added 0, already 1/ } },
    // One verdict for one change, from the installed package: the range on the two-branch
    // repository in every format (the page written outside both repositories), then the
    // probe's dirty working tree and a draft policy printed, never written.
    gate: { mode: "runs", argv: ["gate", "--range", "main..right"], cwd: lanesRepo, expect: /^(PASS|BLOCK|UNPROVEN) {2}/m,
      alsoCwd: lanesRepo, also: [["gate", "--range", "main..right", "--format", "json"], ["gate", "--range", "main..right", "--format", "markdown"],
        ["gate", "--range", "main..right", "--format", "sarif"],
        ["gate", "--range", "main..right", "--format", "html", "--out", path.join(probe, "gate.html")],
        ["gate", repo], ["gate", "init", "--print"]] },
    // The agent hook, from the installed package: a shell event that installs a look-alike
    // package is denied in the agent's own format, an ordinary one is allowed in silence, and
    // install and uninstall write and remove the entries (and the pre-push hook) in a repository.
    guard: { mode: "runs", argv: ["guard", "--agent", "claude"], cwd: scentRepo,
      input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm install expresss" } }),
      expect: /"permissionDecision":"deny"/, alsoCwd: scentRepo,
      also: [["guard", "install", "--agent", "claude,cursor", "--git", scentRepo], ["guard", "uninstall", "--agent", "claude,cursor", "--git", scentRepo]],
      alsoExpect: { [`guard install --agent claude,cursor --git ${scentRepo}`]: /\.claude[\\/]settings\.json/ } },
    // Explicit output paths: by default tree writes into <repo>/scan/, which
    // drift below reads as its evidence graph.
    tree: { mode: "runs", argv: ["tree", ".", path.join(probe, "t.html"),
      "--out", path.join(probe, "tscan")], cwd: repo },
    // Likewise class: its default output is also <repo>/scan/.
    class: { mode: "runs", argv: ["class", ".", path.join(probe, "cl.html"),
      "--out", path.join(probe, "clscan")], cwd: repo },
    // Likewise erd, which replays the probe's one migration.
    erd: { mode: "runs", argv: ["erd", ".", path.join(probe, "er.html"),
      "--out", path.join(probe, "erscan")], cwd: repo },
    drift: { mode: "runs", argv: ["drift",
      "--base", path.join(repo, "scan", "evidence-graph.json"),
      "--head", path.join(repo, "scan", "evidence-graph.json")], cwd: repo },
    // Both revisions are the probe's one commit: the walk proves the command
    // checks a revision out, scans, models, lays out and renders from the
    // installed package, and a delta that finds nothing still draws.
    delta: { mode: "runs", argv: ["delta", "--base", "HEAD", "--head", "HEAD",
      "--out-dir", path.join(probe, "delta")], cwd: repo },
    render: { mode: "runs", argv: ["render", "architecture", ARCH, path.join(probe, "r.html")] },
    compare: { mode: "runs", argv: ["compare", "architecture",
      example("checkout-platform.base.architecture.json"),
      example("checkout-platform.head.architecture.json"), path.join(probe, "c.html")] },
    deliver: { mode: "runs", argv: ["deliver", "architecture", ARCH, path.join(probe, "dv.html"), "--json"] },
    validate: { mode: "runs", argv: ["validate", "architecture", ARCH, "--json"] },
    inspect: { mode: "runs", argv: ["inspect", "architecture", ARCH] },
    check: { mode: "runs", argv: ["check", path.join(probe, "out.html")] },
    guide: { mode: "runs", argv: ["guide", "a request with a cache miss", "--json"] },
    brands: { mode: "runs", argv: ["brands", "stripe", "--json"] },
    examples: { mode: "runs", argv: ["examples"] },
    doctor: { mode: "runs", argv: ["doctor"] },
    demo: { mode: "runs", argv: ["demo", path.join(probe, "demo")] },
    init: { mode: "runs", argv: ["init", "architecture", path.join(probe, "i.json")] },
    import: { mode: "runs", argv: ["import", "mermaid", path.join(probe, "d.mmd"),
      path.join(probe, "im.json"), "--json"] },
    repair: { mode: "runs", argv: ["repair", "architecture", ARCH, path.join(probe, "rp.json"), "--safe"] },
    // Serves over HTTP until interrupted; running it here would hang the publish.
    preview: { mode: "resolves", argv: ["preview"] },
    // Drives real Chrome, which a publish must not require.
    "visual-check": { mode: "resolves", argv: ["visual-check"] },
  };

  for (const name of advertised) {
    if (!WALK[name]) {
      refuse(`the CLI advertises ${name} and this guard does not exercise it. `
        + `Add it to WALK in scripts/prepublish-guard.mjs -- an advertised command `
        + `nobody runs before publishing is how check and examples shipped broken.`);
    }
  }
  for (const name of Object.keys(WALK)) {
    if (!advertised.has(name)) {
      refuse(`this guard exercises ${name}, which the CLI no longer advertises. `
        + `Remove it from WALK, or it is testing a command nobody can find.`);
    }
  }

  const walked = [];
  for (const [name, spec] of Object.entries(WALK)) {
    for (const argv of [spec.argv, ...(spec.also ?? [])]) {
      const result = run(argv, argv === spec.argv ? spec.cwd : (spec.alsoCwd ?? spec.cwd), argv === spec.argv ? spec.input : undefined);
      const output = String(result.stdout ?? "") + String(result.stderr ?? "");
      // The packaging failure, in every spelling Node gives it.
      if (/Cannot find module|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND/.test(output)) {
        refuse(`mirofy ${name}: cannot resolve a module from the installed package. `
          + `Something it needs is missing from the files list in packages/core/package.json.`
          + NEWLINE + output.slice(0, 800));
      }
      if (spec.expect && argv === spec.argv && !spec.expect.test(output)) {
        refuse(`mirofy ${argv.join(" ")}: ran, but its output did not contain ${spec.expect}.`
          + NEWLINE + output.slice(0, 800));
      }
      const alsoWant = argv === spec.argv ? undefined : spec.alsoExpect?.[argv.join(" ")];
      if (alsoWant && !alsoWant.test(output)) {
        refuse(`mirofy ${argv.join(" ")}: ran, but its output did not contain ${alsoWant}.`
          + NEWLINE + output.slice(0, 800));
      }
      if (spec.mode === "runs" && result.status !== 0) {
        refuse(`mirofy ${argv.join(" ")}: exited ${result.status} when installed from the tarball.`
          + NEWLINE + output.slice(0, 800));
      }
    }
    walked.push(name);
  }
  say(`  walked ${walked.length} advertised command(s) from the installed package`);
  const bytes = fs.statSync(tarball).size;
  say(`  ${(bytes / 1024).toFixed(0)} KB, installs, renders, and maps a repository`);
} catch (error) {
  refuse(`the packed tarball does not work when installed:\n${String(error.stderr || error.message).slice(0, 1500)}`);
} finally {
  fs.rmSync(probe, { recursive: true, force: true });
}

// Both from the manifest. The name was written down here and said "mirofy" for
// a whole CI run after the package had been renamed -- the last line anybody
// reads before publishing, quietly naming the wrong package.
const manifest = JSON.parse(fs.readFileSync(path.join(corePath, 'package.json'), 'utf8'));
console.log(`\nprepublish: ${manifest.name}@${manifest.version} is ready to publish.`);
