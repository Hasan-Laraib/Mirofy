// @ts-check
// Gate replay: how often each gate check fires on honest, already-merged
// changes of a public repository. A dev script; it is not shipped.
//
//   node scripts/gate-replay.mjs --repo <clone dir> [--limit 30]
//                                [--mode auto|merges|commits] [--json out.json]
//
// It runs the gate with the default policy (the replayed repositories have no
// mirofy-gate.json) on the last <limit> first-parent merges of the clone's
// default branch, each as `--range <merge>^1..<merge>`. A repository that
// squash-merges has few merge commits; `--mode auto` (the default) then takes
// the last <limit> first-parent commits instead, each as `<c>^1..<c>`. Nothing
// from the repository is run and the registry is not read. It prints the fire
// count of each check and the cite (path:line@sha) of every item found.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { gateForRepository } from '../packages/explain/src/gate-repo.mjs';

const USAGE = `usage: node scripts/gate-replay.mjs --repo <clone dir> [--limit 30]
                                    [--mode auto|merges|commits] [--json out.json]
`;

/** @param {string[]} argv */
function parseArgs(argv) {
  const opts = { repo: '', limit: 30, mode: 'auto', json: '' };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const value = () => {
      const next = argv[index + 1];
      if (next === undefined) fail(`${arg} needs a value`);
      index += 1;
      return next;
    };
    if (arg === '--help' || arg === '-h') { process.stdout.write(USAGE); process.exit(0); }
    else if (arg === '--repo') opts.repo = value();
    else if (arg === '--limit') opts.limit = Number(value());
    else if (arg === '--mode') opts.mode = value();
    else if (arg === '--json') opts.json = value();
    else fail(`unknown argument ${arg}`);
  }
  if (!opts.repo) fail('--repo is required');
  if (!Number.isInteger(opts.limit) || opts.limit < 1) fail('--limit must be a positive whole number');
  if (!['auto', 'merges', 'commits'].includes(opts.mode)) fail('--mode is auto, merges or commits');
  return opts;
}

/** @param {string} why @returns {never} */
function fail(why) {
  process.stderr.write(`gate-replay: ${why}\n${USAGE}`);
  process.exit(2);
}

/** @param {string} dir @param {string[]} args */
function git(dir, args) {
  const out = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (out.status !== 0) throw new Error(`git ${args.join(' ')}: ${out.stderr.trim()}`);
  return out.stdout;
}

/**
 * The changes to replay, newest first: first-parent merges, or first-parent
 * commits when the branch is mostly squash-merged.
 * @param {string} dir @param {number} limit @param {string} mode
 */
function pickChanges(dir, limit, mode) {
  const branch = git(dir, ['symbolic-ref', '--short', 'HEAD']).trim();
  const log = (extra, count) => git(dir, ['log', '--first-parent', `-${count}`, '--format=%H%x09%P%x09%cI%x09%s', ...extra, 'HEAD'])
    .split('\n').filter(Boolean).map((line) => {
      const [sha, parents, date, ...subject] = line.split('\t');
      return { sha, parents: parents.split(' ').filter(Boolean), date, subject: subject.join('\t') };
    });
  let chosen = mode;
  if (mode === 'auto') {
    const recent = log([], limit * 2);
    const merges = recent.filter((entry) => entry.parents.length > 1).length;
    chosen = merges * 2 >= recent.length ? 'merges' : 'commits';
  }
  const picked = chosen === 'merges' ? log(['--merges'], limit) : log([], limit).filter((entry) => entry.parents.length >= 1);
  return { branch, mode: chosen, picked };
}

/** A found item's place: path:line@sha, at the base for a removed line. @param {any} item @param {any} change */
const citeOf = (item, change) => {
  const sha = item?.side === 'base' ? change.base.sha : change.head.sha;
  return `${item?.path ?? '(change)'}${Number.isInteger(item?.line) ? `:${item.line}` : ''}@${String(sha).slice(0, 10)}`;
};

/** What an item says, on one line. @param {any} item */
const detailOf = (item) => {
  const parts = (keys) => keys.map((key) => item?.[key]).filter((part) => part !== undefined && part !== null && part !== '');
  const said = item?.detail
    ?? (parts(['matched', 'text']).join(': ')
    || parts(['lane', 'event', 'name', 'command']).join(' | ')
    || (Array.isArray(item?.codePoints) ? item.codePoints.join(' ') : '')
    || parts(['status', 'name', 'ecosystem']).join(' '));
  const line = String(said).replace(/\s+/g, ' ').trim();
  return line.length > 160 ? `${line.slice(0, 157)}...` : line;
};

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const dir = path.resolve(opts.repo);
  const { branch, mode, picked } = pickChanges(dir, opts.limit, opts.mode);
  const origin = (() => { try { return git(dir, ['remote', 'get-url', 'origin']).trim(); } catch { return null; } })();
  process.stderr.write(`${path.basename(dir)}: ${picked.length} ${mode} on ${branch}\n`);

  /** @type {Map<string, {level: string, fired: number, unread: number, notApplicable: number}>} */
  const counts = new Map();
  const changes = [];
  for (const entry of picked) {
    const range = `${entry.sha}^1..${entry.sha}`;
    const started = Date.now();
    let gate = null;
    let error = null;
    try {
      ({ gate } = await gateForRepository(dir, { range, registry: false }));
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
    }
    const ms = Date.now() - started;
    const fired = [];
    if (gate) {
      for (const check of gate.checks) {
        const count = counts.get(check.id) ?? { level: check.level, fired: 0, unread: 0, notApplicable: 0 };
        if (check.items.length) count.fired += 1;
        if (check.applicable && !check.checked) count.unread += 1;
        if (!check.applicable) count.notApplicable += 1;
        counts.set(check.id, count);
        if (check.items.length) {
          fired.push({ id: check.id, level: check.level,
            items: check.items.map((item) => ({ cite: citeOf(item, gate.change), detail: detailOf(item) })) });
        }
        if (check.applicable && !check.checked) fired.push({ id: check.id, level: check.level, unread: check.reason });
      }
    }
    changes.push({ sha: entry.sha, date: entry.date, subject: entry.subject, range, verdict: gate?.verdict ?? 'error', error, ms, fired });
    process.stderr.write(`  ${entry.sha.slice(0, 10)} ${gate?.verdict ?? `error: ${error}`} (${ms} ms)\n`);
  }

  const replayed = changes.filter((change) => change.verdict !== 'error').length;
  const rates = [...counts].map(([id, count]) => ({ id, ...count, replayed, rate: replayed ? count.fired / replayed : 0 }));
  const out = { repository: path.basename(dir), origin, branch, mode, limit: opts.limit,
    head: git(dir, ['rev-parse', 'HEAD']).trim(), replayed, rates, changes };

  const lines = [`${out.repository} (${origin ?? 'no origin'}), ${branch}, last ${picked.length} first-parent ${mode}, ${replayed} replayed`];
  for (const rate of rates.filter((entry) => entry.fired || entry.unread)) {
    lines.push(`  ${rate.id.padEnd(22)} ${rate.level.padEnd(5)} fired ${rate.fired}/${replayed}${rate.unread ? `, unread ${rate.unread}` : ''}`);
  }
  for (const change of changes) {
    for (const check of change.fired) {
      if (check.unread) lines.push(`  ${check.level} ${check.id} not read at ${change.sha.slice(0, 10)}: ${check.unread}`);
      else for (const item of check.items) lines.push(`  ${check.level} ${check.id} ${item.cite} ${item.detail ?? ''}`.trimEnd());
    }
    if (change.error) lines.push(`  error at ${change.sha.slice(0, 10)}: ${change.error}`);
  }
  process.stdout.write(`${lines.join('\n')}\n`);
  if (opts.json) fs.writeFileSync(opts.json, `${JSON.stringify(out, null, 2)}\n`);
}

main().catch((error) => {
  process.stderr.write(`gate-replay: ${error instanceof Error ? error.stack : String(error)}\n`);
  process.exit(1);
});
