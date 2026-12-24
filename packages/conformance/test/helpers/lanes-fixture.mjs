// The repository `lanes` tests run against: a real history with fixed authors
// and dates, and one branch per scenario. See the table of pair verdicts in
// lanes.test.mjs; each branch is one commit on `main`.
//
// Built once per call, deterministically: same inputs, same shas.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const RUNNER = `import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  return entry.isDirectory() ? walk(full) : full.endsWith('.js') ? [full] : [];
});
const given = process.argv.slice(2);
const files = given.length ? given : walk('src');
for (const file of files) {
  try {
    await import(pathToFileURL(path.resolve(file)).href);
  } catch (error) {
    console.error(\`FAIL \${file}: \${error.message}\`);
    process.exit(1);
  }
}
`;

// test/run.js imports its arguments by a computed specifier, which the scanner
// reports as a gap; acknowledged here so rule outcomes read pass or fail
// rather than unproven. Nothing else in the fixture is computed.
const RULES = {
  rules: [{ kind: 'no-cycles' }],
  acknowledgedGaps: [{
    path: 'test/run.js',
    reasonContains: 'computed import specifier',
    because: 'The test runner imports whatever files it is given; it is not part of the import graph under test.',
  }],
};

const changelog = (extra = {}) => Array.from({ length: 20 }, (_, i) => extra[i + 1] ?? `- entry ${i + 1}`).join('\n') + '\n';

/**
 * @param {string} tmpDir an existing directory to build under
 * @returns {{dir: string, refs: Record<string, string>}}
 */
export function makeLanesFixture(tmpDir) {
  const dir = path.join(tmpDir, 'lanes-repo');
  fs.mkdirSync(dir, { recursive: true });
  const emptyConfig = path.join(tmpDir, 'lanes-gitconfig');
  fs.writeFileSync(emptyConfig, '');
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyConfig,
    GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  };
  const git = (args, extra = {}) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args],
    { cwd: dir, env: { ...env, ...extra }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (files) => {
    for (const [file, content] of Object.entries(files)) {
      const full = path.join(dir, file);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
  };
  let day = 0;
  const commit = (message) => {
    day += 1;
    const date = `2026-03-${String(day).padStart(2, '0')}T12:00:00Z`;
    git(['add', '-A']);
    git(['commit', '-q', '-m', message], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
  };

  git(['init', '-q', '-b', 'main']);
  git(['config', 'core.autocrlf', 'false']);

  // Ten commits of base history; CHANGELOG.md is touched by most of them, but
  // never on lines 2 or 19, which the hub branches edit.
  write({
    'src/lib/math.js': 'export const add = (a, b) => a + b;\n',
    'src/lib/util.js': 'export const id = (x) => x;\n',
    'src/fmt/pad.js': "export const pad = (s) => ' ' + s;\n",
    'src/app.js': "import { add } from './lib/math.js';\nexport const total = add(1, 2);\n",
    'test/run.js': RUNNER,
    'package.json': '{"type":"module"}\n',
    'README.md': '# Lanes fixture\n',
    'CHANGELOG.md': changelog(),
    'architecture-rules.json': JSON.stringify(RULES) + '\n',
  });
  commit('chore: initial layout');
  for (let n = 2; n <= 10; n += 1) {
    if (n % 2 === 0) {
      write({ 'CHANGELOG.md': changelog({ [n + 4]: `- entry ${n + 4} (revised ${n})` }) });
    } else {
      write({ 'README.md': `# Lanes fixture\n\nRevision ${n}.\n` });
    }
    commit(`chore: history ${n}`);
  }
  // Even commits 2..10 touched CHANGELOG.md: five of ten, plus the first.
  const baseChangelog = fs.readFileSync(path.join(dir, 'CHANGELOG.md'), 'utf8').split('\n');

  /** @type {Record<string, string>} */
  const refs = { main: git(['rev-parse', 'HEAD']).trim() };
  const branch = (name, build) => {
    git(['checkout', '-q', '-b', name, 'main']);
    build();
    commit(`feat: ${name}`);
    refs[name] = git(['rev-parse', 'HEAD']).trim();
    git(['checkout', '-q', 'main']);
  };

  branch('rename', () => {
    git(['mv', 'src/lib/math.js', 'src/lib/arith.js']);
    write({ 'src/app.js': "import { add } from './lib/arith.js';\nexport const total = add(1, 2);\n" });
  });
  branch('report', () => write({ 'src/report.js': "import { add } from './lib/math.js';\nexport const report = add(3, 4);\n" }));
  branch('conflict', () => write({ 'src/app.js': "import { add as plus } from './lib/math.js';\nexport const total = plus(1, 2);\n" }));
  branch('docs', () => write({ 'README.md': '# Lanes fixture\n\nDocumented elsewhere.\n' }));
  branch('body', () => write({ 'src/lib/math.js': 'export const add = (a, b) => b + a;\n' }));
  // The cycle spans two directories: imports roll up to directory components,
  // so a cycle inside one directory would not be a cycle between components.
  branch('cyc-a', () => write({ 'src/lib/util.js': "import { pad } from '../fmt/pad.js';\nexport const id = (x) => (pad ? x : x);\n" }));
  branch('cyc-b', () => write({ 'src/fmt/pad.js': "import { id } from '../lib/util.js';\nexport const pad = (s) => id(' ' + s);\n" }));
  branch('hub-a', () => {
    const lines = [...baseChangelog];
    lines[1] = '- entry 2 (hub-a)';
    write({ 'CHANGELOG.md': lines.join('\n') });
  });
  branch('hub-b', () => {
    const lines = [...baseChangelog];
    lines[18] = '- entry 19 (hub-b)';
    write({ 'CHANGELOG.md': lines.join('\n') });
  });
  return { dir, refs };
}

/**
 * Lanes that fork from different points of `main`, built in its own repository
 * (row 6.90). `main` moves on after `early` and `stale` fork: its second commit
 * edits src/lib/math.js (which `early` imports), line 19 of NOTES.md and
 * README.md.
 *
 *   early  forks at the first commit: adds src/feature.js, which imports
 *          ./lib/math.js, and edits line 2 of NOTES.md. Lands cleanly.
 *   late   forks at main's tip: edits src/other.js.
 *   stale  forks at the first commit: edits README.md, which main also edits,
 *          so it does not land cleanly on main by itself.
 *   clash  forks at main's tip: edits line 2 of NOTES.md, as `early` does.
 *   behind points at the first commit: main already contains it.
 *   stale-math forks at the first commit: rewrites src/lib/math.js, which
 *          main also edits, so it does not land; `early` imports that file.
 *
 * @param {string} tmpDir an existing directory to build under
 * @returns {{dir: string, refs: Record<string, string>}}
 */
export function makeDriftFixture(tmpDir) {
  const dir = path.join(tmpDir, 'drift-repo');
  fs.mkdirSync(dir, { recursive: true });
  const emptyConfig = path.join(tmpDir, 'drift-gitconfig');
  fs.writeFileSync(emptyConfig, '');
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyConfig,
    GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  };
  const git = (args, extra = {}) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args],
    { cwd: dir, env: { ...env, ...extra }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (files) => {
    for (const [file, content] of Object.entries(files)) {
      const full = path.join(dir, file);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
  };
  let day = 0;
  const commit = (message) => {
    day += 1;
    const date = `2026-04-${String(day).padStart(2, '0')}T12:00:00Z`;
    git(['add', '-A']);
    git(['commit', '-q', '-m', message], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
  };
  const notes = (extra = {}) => changelog(extra).replaceAll('entry', 'note');

  git(['init', '-q', '-b', 'main']);
  git(['config', 'core.autocrlf', 'false']);
  write({
    'src/lib/math.js': 'export const add = (a, b) => a + b;\n',
    'src/app.js': "import { add } from './lib/math.js';\nexport const total = add(1, 2);\n",
    'src/other.js': 'export const other = 1;\n',
    'test/run.js': RUNNER,
    'package.json': '{"type":"module"}\n',
    'README.md': '# Drift fixture\n',
    'NOTES.md': notes(),
    'architecture-rules.json': JSON.stringify(RULES) + '\n',
  });
  commit('chore: initial layout');
  /** @type {Record<string, string>} */
  const refs = { first: git(['rev-parse', 'HEAD']).trim() };

  const branch = (name, from, build) => {
    git(['checkout', '-q', '-b', name, from]);
    build();
    commit(`feat: ${name}`);
    refs[name] = git(['rev-parse', 'HEAD']).trim();
    git(['checkout', '-q', 'main']);
  };
  branch('early', refs.first, () => write({
    'src/feature.js': "import { add } from './lib/math.js';\nexport const twice = add(2, 2);\n",
    'NOTES.md': notes({ 2: '- note 2 (early)' }),
  }));
  branch('stale', refs.first, () => write({ 'README.md': '# Drift fixture, as stale left it\n' }));
  branch('stale-math', refs.first, () => write({ 'src/lib/math.js': 'export const add = (a, b) => b + a;\nexport const sub = (a, b) => b - a;\n' }));
  // A lane main has already moved past: it points at main's first commit.
  git(['branch', 'behind', refs.first]);
  refs.behind = refs.first;

  write({
    'src/lib/math.js': 'export const add = (a, b) => a + b;\nexport const sub = (a, b) => a - b;\n',
    'NOTES.md': notes({ 19: '- note 19 (main)' }),
    'README.md': '# Drift fixture, as main has it\n',
  });
  commit('chore: main moves on');
  refs.main = git(['rev-parse', 'HEAD']).trim();

  branch('late', 'main', () => write({ 'src/other.js': 'export const other = 2;\n' }));
  branch('clash', 'main', () => write({ 'NOTES.md': notes({ 2: '- note 2 (clash)', 19: '- note 19 (main)' }) }));
  return { dir, refs };
}
