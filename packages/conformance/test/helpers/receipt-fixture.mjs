// The repository the `receipt` tests run against (rows 6.102-6.104): a real
// history with fixed authors and dates, built once per call, so the same
// inputs give the same shas.
//
//   main     src/app/main.js imports src/lib/math.js; a route, a Compose file,
//            a test, a rule file (lib-is-a-leaf, no-cycles) and check-extra.mjs,
//            the command Proof runs (exit 1 when src/app/extra.js exists).
//   feature  src/lib/math.js imports ../app/main.js: lib-is-a-leaf and
//            no-cycles both cross from pass to fail.
//   known    feature plus architecture-baseline.json, generated from feature's
//            own assert report, so both violations are known.
//   tidy     a body-only edit to src/lib/math.js: no relationship changes.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { readRevisionSide } from '../../../explain/src/impact-repo.mjs';
import { assertRules } from '../../../explain/src/assert.mjs';
import { indexModel, incompletenessFor } from '../../../explain/src/query.mjs';
import { buildBaseline, serializeBaseline } from '../../../explain/src/baseline.mjs';

const RULES = {
  rules: [
    { id: 'lib-is-a-leaf', kind: 'forbid-dependency', from: 'src/lib', to: 'src/app' },
    { kind: 'no-cycles' },
  ],
};

// Proof's command: a committed script, so no shell quoting is involved on any
// platform. It leaves a mark in the directory it runs in, which must never be
// the user's checkout.
const CHECK_EXTRA = `import fs from 'node:fs';
fs.writeFileSync('proof-ran.txt', 'ran\\n');
process.exit(fs.existsSync('src/app/extra.js') ? 1 : 0);
`;

const ROUTES = `import express from 'express';
const app = express();
const h = (req, res) => res.end();
app.get('/users/:id', h);
export default app;
`;

const COMPOSE = `services:
  web:
    image: nginx:1.27
  api:
    build: .
`;

export const MATH = 'export const add = (a, b) => a + b;\n';
export const MATH_IMPORTING_APP = "import { total } from '../app/main.js';\nexport const add = (a, b) => a + b;\nexport const again = () => total;\n";

/**
 * The git environment every fixture command runs with: an empty global
 * config, no system config, a fixed identity.
 *
 * @param {string} tmpDir
 */
export function fixtureEnv(tmpDir) {
  const emptyConfig = path.join(tmpDir, 'receipt-gitconfig');
  if (!fs.existsSync(emptyConfig)) fs.writeFileSync(emptyConfig, '');
  return {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyConfig,
    GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  };
}

/**
 * @param {string} tmpDir an existing directory to build under
 * @returns {Promise<{dir: string, refs: Record<string, string>}>}
 */
export async function makeReceiptFixture(tmpDir) {
  const dir = path.join(tmpDir, 'receipt-repo');
  fs.mkdirSync(dir, { recursive: true });
  const env = fixtureEnv(tmpDir);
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
    const date = `2026-05-${String(day).padStart(2, '0')}T12:00:00Z`;
    git(['add', '-A']);
    git(['commit', '-q', '-m', message], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
  };

  git(['init', '-q', '-b', 'main']);
  git(['config', 'core.autocrlf', 'false']);
  write({
    'package.json': '{"type":"module"}\n',
    'src/app/main.js': "import { add } from '../lib/math.js';\nexport const total = add(1, 2);\n",
    'src/lib/math.js': MATH,
    'src/server/routes.js': ROUTES,
    'test/math.test.js': "import { add } from '../src/lib/math.js';\nif (add(1, 2) !== 3) throw new Error('add');\n",
    'check-extra.mjs': CHECK_EXTRA,
    'docker-compose.yml': COMPOSE,
    'architecture-rules.json': `${JSON.stringify(RULES, null, 2)}\n`,
  });
  commit('chore: initial layout');
  /** @type {Record<string, string>} */
  const refs = { main: git(['rev-parse', 'HEAD']).trim() };

  const branch = (name, from, build) => {
    git(['checkout', '-q', '-b', name, from]);
    build();
    commit(`feat: ${name}`);
    refs[name] = git(['rev-parse', 'HEAD']).trim();
  };
  branch('feature', 'main', () => write({ 'src/lib/math.js': MATH_IMPORTING_APP }));

  // The baseline is generated from feature's own report, never hand-written.
  const { side } = await readRevisionSide(dir, refs.feature);
  const report = assertRules({ index: indexModel(side.model), incompleteness: incompletenessFor({ gaps: side.scanGaps }), rules: RULES.rules });
  branch('known', 'feature', () => write({ 'architecture-baseline.json': serializeBaseline(buildBaseline(report)) }));

  branch('tidy', 'main', () => write({ 'src/lib/math.js': 'export const add = (a, b) => b + a;\n' }));
  git(['checkout', '-q', 'main']);
  return { dir, refs };
}
