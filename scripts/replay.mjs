// @ts-check
// Replay: what `mirofy lanes` flags beyond a same-file check, measured on real
// pull-request history.
//
//   node scripts/replay.mjs [--repos file] [--months 6] [--max-pairs 40]
//                           [--out benchmarks/replay/results] [--docs docs/replay.md]
//                           [--render-only results.json] [--help]
//
// Needs `gh`, logged in, to read pull-request metadata. The repositories are
// cloned from GitHub into scratch directories that are removed afterwards.
// Exits 2 when `gh` is missing or not logged in. With --render-only, the report is
// rebuilt from a saved results.json: no network, no gh, no clone.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { replayRepository, listMergedPulls } from '../packages/benchmark/src/replay-run.mjs';
import { summarise, renderMarkdown, renderHtml } from '../packages/benchmark/src/replay-report.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const USAGE = `usage: node scripts/replay.mjs [--repos file] [--months 6] [--max-pairs 40]
                           [--out benchmarks/replay/results] [--docs docs/replay.md]
                           [--render-only results.json]

Replays merged pull requests of the listed repositories and reports what
mirofy lanes flags beyond a same-file check. Needs gh, logged in.
--render-only re-renders report.html and the Markdown from a saved results
file, with no network and no gh.
`;

/** @param {string[]} argv */
function parseArgs(argv) {
  const opts = {
    repos: path.join(root, 'benchmarks/replay/repos.json'), months: 6, maxPairs: 40,
    out: path.join(root, 'benchmarks/replay/results'), docs: path.join(root, 'docs/replay.md'), renderOnly: '',
  };
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(USAGE);
    process.exit(0);
  }
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (value === undefined) throw new Error(`${flag} needs a value`);
    if (flag === '--repos') opts.repos = path.resolve(value);
    else if (flag === '--months') opts.months = Number(value);
    else if (flag === '--max-pairs') opts.maxPairs = Number(value);
    else if (flag === '--out') opts.out = path.resolve(value);
    else if (flag === '--docs') opts.docs = path.resolve(value);
    else if (flag === '--render-only') opts.renderOnly = path.resolve(value);
    else throw new Error(`unknown option ${flag}`);
  }
  if (!Number.isInteger(opts.months) || opts.months < 1) throw new Error('--months must be a whole number of at least 1');
  if (!Number.isInteger(opts.maxPairs) || opts.maxPairs < 1) throw new Error('--max-pairs must be a whole number of at least 1');
  return opts;
}

function requireGh() {
  const status = spawnSync('gh', ['auth', 'status'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (status.error || status.status !== 0) {
    process.stderr.write('replay needs the GitHub CLI (gh), installed and logged in. Run: gh auth login\n');
    process.exit(2);
  }
}

/** @param {string} slug @param {number} page */
function fetchPage(slug, page) {
  const run = spawnSync('gh', ['api', `repos/${slug}/pulls?state=closed&per_page=100&sort=updated&direction=desc&page=${page}`],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
  if (run.error || run.status !== 0) throw new Error(`gh api failed for ${slug}: ${String(run.stderr || run.error?.message || '').trim().split('\n')[0]}`);
  return JSON.parse(run.stdout);
}

/** @param {string} slug @param {string} sinceIso */
const listPulls = (slug, sinceIso) => listMergedPulls(slug, sinceIso, fetchPage);

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const config = JSON.parse(fs.readFileSync(opts.repos, 'utf8'));
  const entries = [...new Map((config.repositories ?? []).map((/** @type {{slug: string, test?: string}} */ r) => [r.slug, r])).values()];
  for (const entry of entries) {
    if (Object.hasOwn(entry, 'test')) {
      process.stderr.write(`running a project's tests in replay is not enabled; remove the test field from ${entry.slug}\n`);
      process.exit(2);
    }
  }
  if (opts.renderOnly) {
    const saved = JSON.parse(fs.readFileSync(opts.renderOnly, 'utf8'));
    const savedRepos = Array.isArray(saved.repositories) ? saved.repositories : [];
    for (const entry of savedRepos) {
      if (entry && Object.hasOwn(entry, 'test')) {
        process.stderr.write(`running a project's tests in replay is not enabled; remove the test field from ${entry.slug}\n`);
        process.exit(2);
      }
    }
    const summary = summarise(savedRepos);
    const meta = { ranAt: String(saved.ranAt), months: Number(saved.months) };
    fs.mkdirSync(opts.out, { recursive: true });
    fs.writeFileSync(path.join(opts.out, 'report.html'), renderHtml(summary, savedRepos, meta));
    fs.mkdirSync(path.dirname(opts.docs), { recursive: true });
    fs.writeFileSync(opts.docs, renderMarkdown(summary, savedRepos, meta));
    process.stderr.write(`wrote ${path.join(opts.out, 'report.html')} and ${opts.docs} from ${opts.renderOnly}\n`);
    return;
  }
  requireGh();
  const ranAt = new Date();
  /** @type {any[]} */
  const results = [];
  for (const entry of entries) {
    process.stderr.write(`replaying ${entry.slug}\n`);
    try {
      results.push(await replayRepository({
        slug: entry.slug, cloneUrl: `https://github.com/${entry.slug}.git`, listPulls,
        months: opts.months, maxPairs: opts.maxPairs, now: ranAt,
      }));
    } catch (error) {
      const message = String(error instanceof Error ? error.message : error).trim().split('\n').find((l) => l.trim()) ?? 'unknown error';
      process.stderr.write(`  failed: ${message}\n`);
      results.push({ slug: entry.slug, error: message });
    }
  }
  results.sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  const summary = summarise(results);
  const meta = { ranAt: ranAt.toISOString(), months: opts.months };
  fs.mkdirSync(opts.out, { recursive: true });
  fs.writeFileSync(path.join(opts.out, 'results.json'), `${JSON.stringify({ ...meta, maxPairs: opts.maxPairs, summary, repositories: results }, null, 2)}\n`);
  if (results.length > 0 && results.every((r) => r.error !== undefined)) {
    process.stderr.write(`every repository failed; wrote ${path.join(opts.out, 'results.json')} only\n`);
    process.exit(1);
  }
  fs.writeFileSync(path.join(opts.out, 'report.html'), renderHtml(summary, results, meta));
  fs.mkdirSync(path.dirname(opts.docs), { recursive: true });
  fs.writeFileSync(opts.docs, renderMarkdown(summary, results, meta));
  process.stderr.write(`wrote ${path.join(opts.out, 'results.json')}, report.html and ${opts.docs}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
  process.exit(1);
});
