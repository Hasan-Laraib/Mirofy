// `npm run scan [-- <repoRoot>] [--out <dir>]`
//
// Runs every v1 adapter against a repository, assembles the evidence graph,
// and writes two artifacts:
//
//   evidence-graph.json — the graph, facts and gaps, via EvidenceGraph.toJSON
//   coverage.md         — the honest coverage report
//
// The revision is read from the target repository's own HEAD: facts are
// pinned to what was actually scanned, not to whatever repository the tool
// happens to run from.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { coverageReport, renderCoverage } from '../../evidence/src/coverage.mjs';
import { repositoryFiles } from '../src/files.mjs';
import { rulesAskForAutorun, scanRepository } from '../src/scan-repository.mjs';

function parseArgs(argv) {
  const args = { repoRoot: process.cwd(), out: null, autorun: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out') {
      args.out = argv[i + 1];
      i += 1;
    } else if (argv[i] === '--autorun') {
      args.autorun = true;
    } else if (!argv[i].startsWith('-')) {
      args.repoRoot = argv[i];
    }
  }
  args.repoRoot = path.resolve(args.repoRoot);
  args.out = path.resolve(args.out ?? path.join(args.repoRoot, 'scan'));
  return args;
}

const { repoRoot, out, autorun: autorunFlag } = parseArgs(process.argv.slice(2));

let revision;
try {
  revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
} catch {
  console.error(`scan: ${repoRoot} is not a git repository (facts are pinned to a revision; there is nothing to pin to).`);
  process.exit(1);
}

// The adapter list lives in src/scan-repository.mjs, shared with `mirofy
// hotspots`, so both read a repository with exactly the same adapters.
// The autorun reader is opt-in: the flag, or a root rule file holding a
// `no-new-autorun` rule, which cannot be checked without it.
const autorun = autorunFlag || rulesAskForAutorun(path.join(repoRoot, 'architecture-rules.json'));
const { graph, inventories, autorun: autorunRead } = await scanRepository({
  repoRoot,
  revision,
  autorun,
  onAdapter: ({ id, facts, gaps, files, ms }) => console.log(`scan: ${id.padEnd(10)} ${String(facts).padStart(5)} facts  ${String(gaps).padStart(3)} gaps  ${String(files).padStart(4)} files  ${ms} ms`),
});
const allFiles = new Set();
for (const inventory of Object.values(inventories)) for (const file of inventory) allFiles.add(file);

// THE DENOMINATOR IS THE REPOSITORY, not the union of what the adapters
// managed to look at. Built from the union, a repository written in a language
// no adapter handles reported "Of 0 files: 0 analysed, 0 not analysed" --
// every unread file invisible rather than listed. The files an adapter reached
// are still folded in, so a path examined outside the walk cannot fall out.
for (const file of repositoryFiles(repoRoot)) allFiles.add(file);
const report = coverageReport(graph, { inventories, allFiles: [...allFiles] });

fs.mkdirSync(out, { recursive: true });
const document = autorunRead
  ? { ...graph.toJSON(), autorun: { schemaVersion: 1, inventory: inventories.autorun, entries: autorunRead.entries,
    unicode: autorunRead.unicode, ignored: autorunRead.ignored } }
  : graph.toJSON();
fs.writeFileSync(path.join(out, 'evidence-graph.json'), JSON.stringify(document, null, 2) + '\n');
fs.writeFileSync(path.join(out, 'coverage.md'), renderCoverage(report));

console.log(`scan: ${graph.facts({}).length} facts, ${graph.gaps().length} gaps at ${revision.slice(0, 7)}`);
console.log(`scan: coverage — ${report.analysed.length} analysed, ${report.gapped.length} with gaps, ${report.notAnalysed.length} not analysed, of ${report.totalFiles} files`);
console.log(`scan: wrote ${path.join(out, 'evidence-graph.json')}`);
console.log(`scan: wrote ${path.join(out, 'coverage.md')}`);
