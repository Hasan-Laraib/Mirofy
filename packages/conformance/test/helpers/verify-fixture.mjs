// The files and model the verify tests read (rows 6.113 onward). Line numbers
// the tests cite are these files' lines; keep them exactly.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isolatedGitEnv, writeFiles } from './autorun-fixture.mjs';

const lines = (...rows) => `${rows.join('\n')}\n`;

export const ARCHITECTURE_MD = lines(
  '# Architecture',
  '',
  'How the shop fits together.',
  '',
  '```mermaid',
  'flowchart LR',
  '  web[Web] --> api[API]',
  '  api --> store[(Stores)]',
  '  store --> api',
  '  web --> store',
  '  api -.- util',
  '  Browser((Browser)) --> web',
  '  util --> store',
  '  api --o store',
  '  classDef hot fill:#f96',
  '```',
  '',
  '```mermaid',
  'sequenceDiagram',
  '  web->>api: GET /cart',
  '```',
);

export const VERIFY_FILES = {
  'package.json': '{"name": "shop", "private": true}\n',
  'src/web/app.js': "import { handle } from '../api/routes.js';\n",
  'src/api/routes.js': lines(
    "import { save } from '../store/repo.js';",
    "import { log } from '../util/log.js';",
    'export const handle = () => save(log);',
  ),
  'src/store/repo.js': lines("import { log } from '../util/log.js';", 'export const save = () => log();'),
  'src/util/log.js': 'export const log = () => {};\n',
  'scripts/util/fmt.js': "import { log } from '../../src/util/log.js';\n",
  'docs/architecture.md': ARCHITECTURE_MD,
};

export const MAPPING = { schemaVersion: 1, boxes: { util: 'src/util', Browser: null } };

const moduleOf = (id) => ({
  id, kind: 'module', labels: [id.split('/').at(-1)], metadata: { modulePath: id },
});

/** A model with no scan behind it: the components matching reads. */
export const SYNTHETIC_MODEL = {
  components: [
    moduleOf('src/web'),
    moduleOf('src/api'),
    moduleOf('src/store'),
    moduleOf('src/util'),
    moduleOf('scripts/util'),
    { id: '@shop/billing', kind: 'package', labels: ['billing'], sources: [{ path: 'packages/billing-svc/package.json' }] },
    { id: 'node:react', kind: 'external', labels: ['react'] },
  ],
  relationships: [],
};

/** What branch `gapped` adds: a computed import specifier, a gap that can hide an import. */
export const LAZY_FILE = { 'src/web/lazy.js': 'export const load = (name) => import(name);\n' };

/**
 * A git repository of the verify files: commit `main` (Ada Lovelace, +01:00)
 * holds them all; branch `gapped` (Grace Hopper, -05:00, 23:30 local) adds
 * `src/web/lazy.js`, whose computed import could hide a dependency. `main`
 * is left checked out.
 *
 * @param {string} tmpDir an existing directory to build under
 * @returns {{dir: string, refs: {main: string, gapped: string}}}
 */
export function makeVerifyFixture(tmpDir) {
  const dir = path.join(tmpDir, 'verify-repo');
  fs.mkdirSync(dir, { recursive: true });
  const env = { ...process.env, ...isolatedGitEnv(tmpDir) };
  const git = (args, extra = {}) => execFileSync('git',
    ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args],
    { cwd: dir, env: { ...env, ...extra }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const commit = (message, name, date) => {
    const email = `${name.split(' ')[0].toLowerCase()}@example.invalid`;
    git(['add', '-A']);
    git(['commit', '-q', '-m', message], {
      GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email,
      GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date,
    });
    return git(['rev-parse', 'HEAD']).trim();
  };
  git(['init', '-q', '-b', 'main']);
  git(['config', 'core.autocrlf', 'false']);
  writeFiles(dir, VERIFY_FILES);
  const main = commit('feat: shop modules', 'Ada Lovelace', '2026-01-05T09:00:00+01:00');
  git(['checkout', '-q', '-b', 'gapped']);
  writeFiles(dir, LAZY_FILE);
  const gapped = commit('feat: lazy pages', 'Grace Hopper', '2026-02-10T23:30:00-05:00');
  git(['checkout', '-q', 'main']);
  return { dir, refs: { main, gapped } };
}
