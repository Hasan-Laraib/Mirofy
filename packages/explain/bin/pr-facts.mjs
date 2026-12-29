// pr-facts --refspecs <pulls.json> [--self <n>] [--collisions-limit <n>]
// pr-facts --repo <dir> --base <rev> --head <rev> [--base-ref <name>] [--rules-name <path>]
//          [--pulls <pulls.json> | --pulls-gap <text>] [--self <n>] [--collisions true|false]
//          [--collisions-limit <n>] [--collisions-seconds <n>] --out <pr-facts.json> [--github-output <file>]
//
// The facts of a pull request (row 6.123): what it reaches by imports, which of
// the base's top hotspots it changes, red flags each cited to a file, and how it
// collides with the other open pull requests. An Action helper beside
// pr-report, run from the Action's own checkout; `mirofy` does not advertise it.
//
// It reaches no network. The Action lists the open pull requests (`--pulls`) and
// fetches their heads; `--refspecs` turns that list into the refspecs to fetch,
// one `refs/pull/<n>/head` per pull request that will be compared, and prints
// nothing when the file or the limit cannot be read (the main mode then says why).
//
// Exit 0 whenever the facts were written, however many parts could not be
// checked: each says why inside the file. Exit 2 when it could not run: a missing
// `--repo`, `--base`, `--head` or `--out`, an unknown flag, a revision that names
// no commit, or an output path that could be read as more than one output.
// A `--github-output` that cannot be written also exits 2, after the facts file
// was written; the message says so.
//
// stderr and the step outputs hold counts and the facts path only. Titles, branch
// names and paths come from people who are not the reader, and a log line can be
// read as a command.

import fs from 'node:fs';
import path from 'node:path';
import { prFactsForRepository } from '../src/pr-facts-repo.mjs';
import { selectPulls } from '../src/pr-collisions.mjs';
import { ChangeSetError } from '../src/git-history.mjs';
import { inertJson } from '../src/autorun.mjs';

const VALUE_FLAGS = new Set([
  'refspecs', 'repo', 'base', 'head', 'base-ref', 'rules-name', 'pulls', 'pulls-gap', 'self', 'collisions',
  'collisions-limit', 'collisions-seconds', 'out', 'github-output',
]);

function fail(message) {
  console.error(`pr-facts: ${message}`);
  process.exit(2);
}

const flags = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i];
  if (!arg.startsWith('--') || !VALUE_FLAGS.has(arg.slice(2))) fail(`unknown argument ${JSON.stringify(arg)}; see the usage at the top of this file.`);
  if (i + 1 >= argv.length) fail(`${arg} needs a value.`);
  flags[arg.slice(2)] = argv[i + 1];
  i += 1;
}

const wholeNumber = (value) => (/^[0-9]{1,9}$/.test(String(value)) ? Number(value) : null);
let self = null;
if (flags.self !== undefined) {
  self = wholeNumber(flags.self);
  if (self === null) fail('--self must be a pull request number.');
}

if (flags.refspecs !== undefined) {
  try {
    const { refspecs } = selectPulls(JSON.parse(fs.readFileSync(path.resolve(flags.refspecs), 'utf8')), {
      self, limit: flags['collisions-limit'],
    });
    if (refspecs.length) process.stdout.write(`${refspecs.join('\n')}\n`);
  } catch {
    // Nothing to fetch; the facts step states why collisions were not compared.
  }
  process.exit(0);
}

for (const name of ['repo', 'base', 'head', 'out']) {
  if (!flags[name]) fail(`--${name} is required.`);
}
const outFile = path.resolve(flags.out);
if (/[\r\n]/.test(outFile)) fail('--out must not contain a line break.');

// The list of open pull requests: given, or a stated reason it is not.
let pulls = null;
let gap = flags['pulls-gap'] ?? null;
if (flags.pulls !== undefined) {
  let text = null;
  try { text = fs.readFileSync(path.resolve(flags.pulls), 'utf8'); } catch (error) {
    gap = `the list of open pull requests could not be read: ${error?.code ?? 'unreadable'}`;
  }
  if (text !== null) {
    try { pulls = JSON.parse(text); } catch { gap = 'the list of open pull requests could not be read: not valid JSON'; }
  }
}

let facts;
try {
  ({ facts } = await prFactsForRepository(path.resolve(flags.repo), {
    base: flags.base,
    head: flags.head,
    baseRef: flags['base-ref'] || null,
    ...(flags['rules-name'] ? { rulesName: flags['rules-name'] } : {}),
    collisions: {
      enabled: flags.collisions ?? 'true', pulls, gap, self,
      limit: flags['collisions-limit'], seconds: flags['collisions-seconds'],
    },
  }));
} catch (error) {
  if (error instanceof ChangeSetError) fail(String(error.message).split('\n')[0]);
  // Only a code or a name: the message may hold text from the repository.
  fail(`could not gather the facts: ${error?.code ?? error?.name ?? 'error'}`);
}

// Written whole or not at all: a crash must not leave half a file for pr-report to read.
const temp = `${outFile}.${process.pid}.tmp`;
try {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(temp, `${inertJson(facts)}\n`);
  fs.renameSync(temp, outFile);
} catch (error) {
  fail(`cannot write --out: ${error?.code ?? 'error'}`);
} finally {
  fs.rmSync(temp, { force: true });
}

const flagsFound = facts.redFlags.checked ? facts.redFlags.flags.filter((flag) => flag.found).length : 0;
const colliding = facts.collisions.checked
  ? facts.collisions.compared.filter((one) => one.verdict === 'conflict' || one.verdict === 'breaks-together').length
  : 0;

if (flags['github-output']) {
  // Integers and one absolute path, each on one line: nothing else may reach a step output.
  try {
    fs.appendFileSync(flags['github-output'], `red-flags=${flagsFound}\ncollisions=${colliding}\nfacts-path=${outFile}\n`);
  } catch (error) {
    // The facts file is already whole on disk; the log must not say otherwise.
    fail(`cannot write --github-output: ${error?.code ?? 'error'} (the facts were written to --out; the step outputs were not set)`);
  }
}

const compared = facts.collisions.checked ? facts.collisions.compared.length : 0;
const parts = ['reach', 'hotspots', 'redFlags', 'collisions'];
console.error(`pr-facts: ${flagsFound} red flag kind(s), ${colliding} of ${compared} compared pull request(s) collide, `
  + `${parts.filter((part) => !facts[part].checked).length} of ${parts.length} part(s) not checked`);
