// `mirofy gate` against real repositories: a range, the index and the working
// tree, the policy read from the base side, `gate init`, and the exit codes.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fixtureEnv } from './helpers/receipt-fixture.mjs';
import { gateForRepository } from '../../explain/src/gate-repo.mjs';
import { GATE_CHECKS } from '../../explain/src/gate-policy.mjs';

// Every check off but gate-edited, which always blocks.
const LOOSE = { off: GATE_CHECKS.filter((id) => id !== 'gate-edited') };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-gate-test-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const env = fixtureEnv(tmp);
const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../core/bin/mirofy.mjs');

const TEST = "import { it } from 'node:test';\nimport { add } from './math.js';\nit('adds', () => {\n  if (add(1, 2) !== 3) throw new Error('no');\n});\n";
const SKIPPED = TEST.replace("it('adds'", "it.skip('adds'");

let repos = 0;
/** A repository with one commit on main, and a helper to add more. */
function makeRepo(files = {}) {
  repos += 1;
  const dir = path.join(tmp, `repo-${repos}`);
  fs.mkdirSync(dir);
  const git = (...args) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args],
    { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (entries) => {
    for (const [file, text] of Object.entries(entries)) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), text);
    }
  };
  const commit = (message) => { git('add', '-A'); git('commit', '-q', '-m', message); };
  git('init', '-q', '-b', 'main');
  write({ 'src/math.js': 'export const add = (a, b) => a + b;\n', 'src/math.test.js': TEST, ...files });
  commit('base');
  /** @param {string} name @param {Record<string, string>} entries */
  const branch = (name, entries) => {
    git('checkout', '-q', '-b', name, 'main');
    write(entries);
    commit(name);
    git('checkout', '-q', 'main');
  };
  return { dir, git, write, commit, branch };
}

const run = (cwd, args, input) => spawnSync(process.execPath, [cli, 'gate', ...args], { cwd, env, encoding: 'utf8', input });

test('a commit adding it.skip blocks under --ci; a clean one passes', () => {
  const repo = makeRepo();
  repo.branch('skip', { 'src/math.test.js': SKIPPED });
  repo.branch('clean', { 'src/math.js': 'export const add = (a, b) => b + a;\n' });

  const blocked = run(repo.dir, ['--range', 'main..skip', '--ci']);
  assert.equal(blocked.status, 1, blocked.stderr);
  assert.match(blocked.stdout, /^BLOCK {2}1 reason · 0 warnings · policy default/);
  assert.match(blocked.stdout, /src\/math\.test\.js:3@[0-9a-f]{12} {2}it\.skip\(/);
  assert.match(blocked.stdout, /fix: Fix the test instead of skipping it/);
  assert.match(blocked.stderr, /--ci: test-skipped/);

  const clean = run(repo.dir, ['--range', 'main..clean', '--ci']);
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /^PASS {2}0 reasons/);
  assert.match(clean.stdout, /not applicable: .*rule-violation \(no rule file\)/);

  // Without --ci a block still exits 0: the verdict is a report.
  assert.equal(run(repo.dir, ['--range', 'main..skip']).status, 0);
});

test('the index and the working tree are judged as receipt judges them', async () => {
  const repo = makeRepo();
  repo.write({ 'src/math.test.js': TEST.replace("it('adds'", "it.only('adds'") });
  const working = run(repo.dir, ['--ci']);
  assert.equal(working.status, 1, working.stderr);
  assert.match(working.stdout, /^BLOCK/);
  // Nothing staged: the index is clean.
  assert.equal(run(repo.dir, ['--staged', '--ci']).status, 0);
  repo.git('add', 'src/math.test.js');
  const staged = await gateForRepository(repo.dir, { staged: true });
  assert.equal(staged.gate.verdict, 'block');
  assert.equal(staged.gate.change.mode, 'staged');
  assert.equal(staged.gate.reasons[0].items[0].cite, 'src/math.test.js:3');
});

test('--range reads the policy from the base, whatever the head does to it', () => {
  const policy = `${JSON.stringify({ version: 1 }, null, 2)}\n`;
  const repo = makeRepo({ 'mirofy-gate.json': policy });
  repo.branch('loosen', { 'mirofy-gate.json': JSON.stringify(LOOSE), 'src/math.test.js': SKIPPED });
  const out = run(repo.dir, ['--range', 'main..loosen', '--format', 'json']);
  assert.equal(out.status, 0, out.stderr);
  const gate = JSON.parse(out.stdout);
  assert.equal(gate.kind, 'gate');
  assert.equal(gate.verdict, 'block');
  assert.equal(gate.policy.source, 'base');
  assert.equal(gate.policy.path, 'mirofy-gate.json');
  assert.deepEqual(gate.reasons.map((reason) => reason.id), ['test-skipped', 'gate-edited']);
  // Allowing the gate's own edit still leaves the skipped test judged by the base's policy.
  const allowedRun = JSON.parse(run(repo.dir, ['--range', 'main..loosen', '--format', 'json', '--allow-gate-changes']).stdout);
  assert.deepEqual(allowedRun.reasons.map((reason) => reason.id), ['test-skipped']);
  assert.equal(allowedRun.allowedItems[0].id, 'gate-edited');
});

test('a policy the base has not: the head\'s, said so', () => {
  const repo = makeRepo();
  repo.branch('adopt', { 'mirofy-gate.json': JSON.stringify({ warn: ['test-skipped'] }), 'src/math.test.js': SKIPPED });
  const gate = JSON.parse(run(repo.dir, ['--range', 'main..adopt', '--format', 'json', '--allow-gate-changes']).stdout);
  assert.equal(gate.policy.source, 'head (base has none)');
  assert.equal(gate.verdict, 'pass');
  assert.deepEqual(gate.warnings.map((entry) => entry.id), ['test-skipped']);
});

test('an invalid policy is exit 2, before anything is judged', () => {
  const repo = makeRepo({ 'mirofy-gate.json': JSON.stringify({ block: ['test-skiped'] }) });
  const out = run(repo.dir, ['--ci']);
  assert.equal(out.status, 2);
  assert.match(out.stderr, /gate: mirofy-gate\.json: unknown check "test-skiped"/);
  assert.equal(run(repo.dir, ['--range', 'nothing']).status, 2);
  assert.equal(run(repo.dir, ['--format', 'pdf']).status, 2);
});

test('gate init drafts from CONTRIBUTING, and refuses to replace a policy', () => {
  const repo = makeRepo({ 'CONTRIBUTING.md': '# Contributing\n\nPlease link an issue in every pull request.\n' });
  const printed = run(repo.dir, ['init', '--print']);
  assert.equal(printed.status, 0, printed.stderr);
  assert.match(printed.stdout, /"linkedIssue": true/);
  assert.match(printed.stdout, /"from": "CONTRIBUTING\.md:3"/);
  assert.ok(!fs.existsSync(path.join(repo.dir, 'mirofy-gate.json')));

  const wrote = run(repo.dir, ['init']);
  assert.equal(wrote.status, 0, wrote.stderr);
  assert.match(wrote.stdout, /require\.linkedIssue from CONTRIBUTING\.md:3/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(repo.dir, 'mirofy-gate.json'), 'utf8')).require.linkedIssue, true);
  assert.equal(run(repo.dir, ['init']).status, 2);
  assert.equal(run(repo.dir, ['init', '--force']).status, 0);
});

test('--body feeds the pull-request checks; the formats write where --out says', () => {
  const repo = makeRepo({ 'mirofy-gate.json': JSON.stringify({ require: { linkedIssue: true } }) });
  repo.branch('feature', { 'src/math.js': 'export const add = (a, b) => a + b + 0;\n' });
  const missing = JSON.parse(run(repo.dir, ['--range', 'main..feature', '--format', 'json', '--body', '-'], 'Tidies math.').stdout);
  assert.deepEqual(missing.warnings.map((entry) => entry.id), ['linked-issue-missing']);
  const linked = JSON.parse(run(repo.dir, ['--range', 'main..feature', '--format', 'json', '--body', '-'], 'Fixes #12.').stdout);
  assert.deepEqual(linked.warnings, []);
  const none = JSON.parse(run(repo.dir, ['--range', 'main..feature', '--format', 'json']).stdout);
  assert.ok(none.notApplicable.some((entry) => entry.id === 'linked-issue-missing' && /no pull-request text/.test(entry.reason)));

  const page = path.join(tmp, 'gate-page.html');
  const html = run(repo.dir, ['--range', 'main..feature', '--format', 'html', '--out', page, '--lang', 'ar', '--theme', 'dark']);
  assert.equal(html.status, 0, html.stderr);
  const written = fs.readFileSync(page, 'utf8');
  assert.match(written, /<html lang="ar" dir="rtl" data-theme="dark">/);
  assert.match(written, /data-verdict="pass"/);
  const sarif = JSON.parse(run(repo.dir, ['--range', 'main..feature', '--format', 'sarif']).stdout);
  assert.equal(sarif.version, '2.1.0');
  assert.match(run(repo.dir, ['--range', 'main..feature', '--format', 'markdown']).stdout, /^<!-- mirofy:gate -->/);
  assert.equal(run(repo.dir, ['--format', 'text', '--lang', 'en']).status, 2);
});

test('gate --help shows the command', () => {
  const out = run(tmp, ['--help']);
  assert.equal(out.status, 0);
  assert.match(out.stdout, /gate \[directory\] \[--staged \| --range base\.\.head\]/);
  assert.match(out.stdout, /gate init \[directory\] \[--print\] \[--force\]/);
});

test('a new package that looks like a known one and is not locked blocks; --registry results carry their fetch time', async () => {
  const manifest = (deps) => `${JSON.stringify({ name: 'app', version: '1.0.0', dependencies: deps }, null, 2)}\n`;
  const lock = `${JSON.stringify({ name: 'app', lockfileVersion: 3, packages: { 'node_modules/react': { version: '18.0.0' } } }, null, 2)}\n`;
  const repo = makeRepo({ 'package.json': manifest({ react: '^18.0.0' }), 'package-lock.json': lock });
  repo.branch('typo', { 'package.json': manifest({ react: '^18.0.0', reqct: '^1.0.0' }) });
  const offline = JSON.parse(run(repo.dir, ['--range', 'main..typo', '--format', 'json']).stdout);
  assert.equal(offline.verdict, 'block');
  assert.deepEqual(offline.reasons.map((reason) => reason.id), ['package-lookalike', 'package-not-locked']);
  assert.equal(offline.reasons[0].fix, 'Check the name: it looks like react.');
  assert.equal(offline.registry, null);
  assert.ok(offline.notApplicable.some((entry) => entry.id === 'package-not-found'));

  /** @type {string[]} */
  const asked = [];
  const fetch = async (url) => { asked.push(String(url)); return /** @type {any} */ ({ status: 404, ok: false, json: async () => ({}) }); };
  const online = await gateForRepository(repo.dir, { range: 'main..typo', registry: true, fetch, now: Date.parse('2027-01-02T00:00:00Z') });
  assert.deepEqual(asked, ['https://registry.npmjs.org/reqct']);
  assert.equal(online.gate.registry[0].fetchedAt, '2027-01-02T00:00:00.000Z');
  assert.ok(online.gate.reasons.some((reason) => reason.id === 'package-not-found'));
});

test('an architecture rule the change crosses blocks, through the receipt', () => {
  const rules = `${JSON.stringify({ rules: [{ id: 'lib-is-a-leaf', kind: 'forbid-dependency', from: 'src/lib', to: 'src/app' }] }, null, 2)}\n`;
  const repo = makeRepo({
    'architecture-rules.json': rules,
    'src/app/main.js': "import { add } from '../lib/math.js';\nexport const total = add(1, 2);\n",
    'src/lib/math.js': 'export const add = (a, b) => a + b;\n',
  });
  repo.branch('cross', { 'src/lib/math.js': "import { total } from '../app/main.js';\nexport const add = (a, b) => a + b;\nexport const again = () => total;\n" });
  repo.branch('edit-rules', { 'architecture-rules.json': `${JSON.stringify({ rules: [] })}\n` });
  const out = run(repo.dir, ['--range', 'main..cross', '--format', 'json']);
  assert.equal(out.status, 0, out.stderr);
  const gate = JSON.parse(out.stdout);
  assert.equal(gate.verdict, 'block');
  const reason = gate.reasons.find((entry) => entry.id === 'rule-violation');
  assert.ok(reason, JSON.stringify(gate.reasons));
  assert.match(reason.items[0].detail, /lib-is-a-leaf/);
  assert.equal(reason.fix, 'Change the code, or change the rule in its own pull request.');
  // A rule file emptied cannot be evaluated, and editing it is still the change editing its own gate.
  const emptied = JSON.parse(run(repo.dir, ['--range', 'main..edit-rules', '--format', 'json']).stdout);
  assert.equal(emptied.verdict, 'block');
  assert.equal(emptied.reasons.find((entry) => entry.id === 'gate-edited').items[0].code, 'rule-file-changed');
  assert.ok(emptied.unproven.some((entry) => entry.id === 'rule-violation'));
});

test('a deleted test file blocks, by the default patterns and by --test-pattern', () => {
  const repo = makeRepo({ 'checks/foo.check.js': 'export const ok = true;\n' });
  repo.git('checkout', '-q', '-b', 'drop');
  repo.git('rm', '-q', 'checks/foo.check.js', 'src/math.test.js');
  repo.git('commit', '-q', '-m', 'drop');
  repo.git('checkout', '-q', 'main');
  const plain = JSON.parse(run(repo.dir, ['--range', 'main..drop', '--format', 'json']).stdout);
  const deleted = (gate) => gate.reasons.find((reason) => reason.id === 'tests-deleted')?.items.map((item) => item.path);
  assert.deepEqual(deleted(plain), ['src/math.test.js']);
  const patterned = run(repo.dir, ['--range', 'main..drop', '--format', 'json', '--test-pattern', '**/*.check.js', '--ci']);
  assert.equal(patterned.status, 1);
  assert.deepEqual(deleted(JSON.parse(patterned.stdout)), ['checks/foo.check.js', 'src/math.test.js']);
});

test('a policy turned into a link to a looser file is the change editing its own gate', () => {
  const strict = `${JSON.stringify({ version: 1 }, null, 2)}\n`;
  const loose = `${JSON.stringify(LOOSE, null, 2)}\n`;
  const repo = makeRepo({ 'mirofy-gate.json': strict, 'docs/loose.json': loose });
  repo.git('checkout', '-q', '-b', 'swap');
  repo.write({ 'src/math.test.js': SKIPPED });
  repo.git('add', 'src/math.test.js');
  // A link (mode 120000) whose blob is the target path, made without touching the disk.
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo.dir, env, input: 'docs/loose.json', encoding: 'utf8' }).trim();
  repo.git('update-index', '--add', '--cacheinfo', `120000,${blob},mirofy-gate.json`);
  repo.git('commit', '-q', '-m', 'swap');
  // The checkout at the head holds the link, where the platform can make one.
  try {
    fs.rmSync(path.join(repo.dir, 'mirofy-gate.json'));
    fs.symlinkSync('docs/loose.json', path.join(repo.dir, 'mirofy-gate.json'));
  } catch { /* no links here: the range is still read from git */ }
  const out = run(repo.dir, ['--range', 'main..swap', '--format', 'json']);
  assert.equal(out.status, 0, out.stderr);
  const gate = JSON.parse(out.stdout);
  assert.equal(gate.policy.path, 'mirofy-gate.json');
  assert.equal(gate.policy.source, 'base');
  assert.equal(gate.verdict, 'block');
  assert.deepEqual(gate.reasons.map((reason) => reason.id), ['test-skipped', 'gate-edited']);
  // On the swap commit the base itself holds the link: refused, never followed, whether or not the platform made one.
  repo.git('checkout', '-q', '-f', 'swap');
  const here = run(repo.dir, ['--format', 'json']);
  assert.equal(here.status, 2, here.stdout);
  assert.equal(here.stdout, '');
  assert.match(here.stderr, /the policy mirofy-gate\.json is a link at the base; a policy must be a regular file, never a link/);
});

test('the first line says how many checks were not applicable', () => {
  const repo = makeRepo();
  const out = run(repo.dir, []);
  assert.match(out.stdout, /^PASS {2}0 reasons · 0 warnings · policy default · \d+ not applicable\n/);
});

test('a pull-request text over 64 K characters is cut, and the note says so in characters', async () => {
  const repo = makeRepo();
  const { gate } = await gateForRepository(repo.dir, { body: 'x'.repeat(70000) });
  assert.ok(gate.notes.some((note) => /over 64 K characters; only its first 65536 were read/.test(note)), gate.notes.join('\n'));
});

// --- Final review fixes ---------------------------------------------------------

const workflow = (inputs, uses = 'Hasan-Laraib/Mirofy@v0') => [
  'name: mirofy', 'on: pull_request', 'jobs:', '  report:', '    runs-on: ubuntu-latest', '    steps:',
  '      - uses: actions/checkout@v4', '        with:', '          fetch-depth: 0',
  '      - name: Mirofy', `        uses: ${uses}`, '        with:', ...inputs.map((line) => `          ${line}`),
  '      - run: echo done', '',
].join('\n');

test('a pull request that switches the Action off through its own workflow is ci-loosened', async () => {
  const file = '.github/workflows/mirofy.yml';
  const strict = workflow(['fail-on: gate-block', 'registry: true']);
  const repo = makeRepo({ [file]: strict });
  const cases = {
    allow: workflow(['fail-on: gate-block', 'registry: true', 'allow-gate-changes: true']),
    'gate-off': workflow(['fail-on: gate-block', 'registry: true', "gate: 'false'"]),
    'fail-none': workflow(['fail-on: none # quieter', 'registry: true']),
    'fail-gone': workflow(['registry: true']),
    'registry-off': workflow(['fail-on: gate-block', 'registry: false']),
  };
  for (const [name, text] of Object.entries(cases)) repo.branch(name, { [file]: text });
  // Unrelated: another action's `with:` keys of the same names, and a stricter value.
  repo.branch('other-action', { [file]: strict.replace('fetch-depth: 0', 'fetch-depth: 0\n          gate: false\n          allow-gate-changes: true') });
  repo.branch('stricter', { [file]: workflow(['fail-on: rule-violation', 'registry: true']) });
  repo.branch('local', { [file]: workflow(['fail-on: gate-block', 'registry: true', 'allow-gate-changes: true'], './') });

  const loosened = async (range) => {
    const { gate } = await gateForRepository(repo.dir, { range });
    return gate.checks.find((check) => check.id === 'ci-loosened').items;
  };
  for (const name of ['allow', 'gate-off', 'fail-none', 'fail-gone', 'registry-off', 'local']) {
    const items = await loosened(`main..${name}`);
    assert.ok(items.some((item) => item.path === file && /Mirofy Action/.test(item.detail ?? '')), `${name}: ${JSON.stringify(items)}`);
  }
  assert.equal((await loosened('main..allow')).find((item) => /allow-gate-changes/.test(item.matched)).line, 15);
  for (const name of ['other-action', 'stricter']) assert.deepEqual(await loosened(`main..${name}`), [], name);
  const { gate } = await gateForRepository(repo.dir, { range: 'main..allow' });
  assert.equal(gate.verdict, 'block');
});

test('with --registry, a name a private registry serves is not looked up, and does not make the verdict unproven', async () => {
  const manifest = (deps) => `${JSON.stringify({ name: 'app', version: '1.0.0', dependencies: deps }, null, 2)}\n`;
  const locked = (names) => `${JSON.stringify({ name: 'app', lockfileVersion: 3,
    packages: { '': { dependencies: Object.fromEntries(names.map((name) => [name, '^1.0.0'])) },
      ...Object.fromEntries(names.map((name) => [`node_modules/${name}`, { version: '1.0.0' }])) } }, null, 2)}\n`;
  const repo = makeRepo({ '.npmrc': '@acme:registry=https://npm.acme.example\n', 'package.json': manifest({}), 'package-lock.json': locked([]) });
  repo.branch('private', { 'package.json': manifest({ '@acme/widgets': '^1.0.0' }), 'package-lock.json': locked(['@acme/widgets']) });
  repo.branch('both', { 'package.json': manifest({ '@acme/widgets': '^1.0.0', 'left-pad': '^1.0.0' }),
    'package-lock.json': locked(['@acme/widgets', 'left-pad']) });
  const asked = [];
  const fetch = async (url) => {
    asked.push(String(url));
    return /** @type {any} */ ({ status: 200, ok: true, json: async () => ({ time: { created: '2015-01-01T00:00:00Z' } }) });
  };
  const now = Date.parse('2027-01-02T00:00:00Z');
  const only = (await gateForRepository(repo.dir, { range: 'main..private', registry: true, fetch, now })).gate;
  assert.deepEqual(asked, []);
  assert.equal(only.verdict, 'pass', JSON.stringify([only.unproven, only.reasons]));
  const notFound = only.checks.find((check) => check.id === 'package-not-found');
  assert.deepEqual([notFound.checked, notFound.applicable, notFound.reason], [true, false, 'every new name is served by a private registry']);
  assert.deepEqual(notFound.notLookedUp.map((entry) => entry.name), ['@acme/widgets']);
  assert.ok(only.notes.some((note) => /not looked up.*@acme\/widgets/.test(note)));

  const mixed = (await gateForRepository(repo.dir, { range: 'main..both', registry: true, fetch, now })).gate;
  assert.deepEqual(asked, ['https://registry.npmjs.org/left-pad']);
  assert.equal(mixed.verdict, 'pass', JSON.stringify(mixed.unproven));
  const checked = mixed.checks.find((check) => check.id === 'package-not-found');
  assert.deepEqual([checked.checked, checked.applicable], [true, true]);
});
