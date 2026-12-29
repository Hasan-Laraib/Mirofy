// The repository the pull-request facts tests read (rows 6.119 onward). Line
// numbers the tests cite are these files' lines; keep them exactly.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isolatedGitEnv, writeFiles } from './autorun-fixture.mjs';

const lines = (...rows) => `${rows.join('\n')}\n`;

/**
 * Branches, one commit each off `main`: `flags` (deletes a test, edits CI,
 * adds a package and an install script, hides a code point, adds go.mod),
 * `wide` (51 new files), `quiet` (a README line), `moved` (renames a test and
 * the workflow).
 *
 * @param {string} tmpDir an existing directory to build under
 * @returns {{dir: string, refs: {main: string, flags: string, wide: string, quiet: string, moved: string}}}
 */
export function makePrFactsFixture(tmpDir) {
  const dir = path.join(tmpDir, 'pr-facts-repo');
  fs.mkdirSync(dir, { recursive: true });
  const env = {
    ...process.env, ...isolatedGitEnv(tmpDir),
    GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  };
  const git = (args, extra = {}) => execFileSync('git',
    ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args],
    { cwd: dir, env: { ...env, ...extra }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  let day = 0;
  const commit = (message) => {
    day += 1;
    const date = `2026-04-0${day}T12:00:00Z`;
    git(['add', '-A']);
    git(['commit', '-q', '-m', message], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
    return git(['rev-parse', 'HEAD']).trim();
  };
  const rewrite = (rel, edit) => {
    const file = path.join(dir, ...rel.split('/'));
    fs.writeFileSync(file, edit(fs.readFileSync(file, 'utf8')));
  };
  const workflow = lines('name: ci', 'on: pull_request', 'jobs:', '  test:', '    runs-on: ubuntu-latest', '    steps:', '      - run: npm test');

  git(['init', '-q', '-b', 'main']);
  git(['config', 'core.autocrlf', 'false']);
  writeFiles(dir, {
    'package.json': lines('{', '  "name": "shop",', '  "private": true,', '  "type": "module",', '  "dependencies": {',
      '    "left-pad": "1.3.0"', '  }', '}'),
    'src/core.js': lines('export const core = () => 1;'),
    'src/api.js': lines("import { core } from './core.js';", 'export const api = () => core();'),
    'src/web.js': lines("import { api } from './api.js';", 'export const web = () => api();'),
    'test/core.test.js': lines("import { core } from '../src/core.js';"),
    'test/api.test.js': lines("import { api } from '../src/api.js';"),
    '.github/workflows/ci.yml': workflow,
    'AGENTS.md': lines('# Agents', '', 'Run the tests.'),
    'README.md': lines('# Shop'),
    'architecture-rules.json': lines('{"rules": [{"id": "no-cycles", "kind": "no-cycles"}]}'),
  });
  const first = commit('chore: initial layout');
  const history = [first];
  for (const n of [2, 3, 4, 5]) {
    rewrite('src/core.js', (text) => `${text}export const c${n} = () => ${n};\n`);
    if (n === 2 || n === 4) rewrite('src/api.js', (text) => `${text}export const a${n} = () => ${n};\n`);
    history.push(commit(`feat: step ${n}`));
  }
  const main = history[history.length - 1];

  const branch = (name, edit) => {
    git(['checkout', '-q', '-b', name, 'main']);
    edit();
    const sha = commit(`feat: ${name}`);
    return sha;
  };
  const flags = branch('flags', () => {
    rewrite('src/core.js', (text) => text.replace('export const core = () => 1;', 'export const core = () => 10;'));
    fs.rmSync(path.join(dir, 'test', 'api.test.js'));
    rewrite('.github/workflows/ci.yml', (text) => `${text}      - run: npm run lint\n`);
    writeFiles(dir, {
      'package.json': lines('{', '  "name": "shop",', '  "private": true,', '  "type": "module",', '  "scripts": {',
        '    "postinstall": "node setup.js"', '  },', '  "dependencies": {', '    "is-even": "1.0.0",',
        '    "left-pad": "1.3.0"', '  }', '}'),
      'AGENTS.md': lines('# Agents', '', 'Run the tests.\u202E'),
      'go.mod': lines('module example.invalid/shop'),
    });
  });
  const wide = branch('wide', () => {
    const files = {};
    for (let n = 1; n <= 51; n += 1) files[`docs/notes/n${String(n).padStart(2, '0')}.md`] = lines(`# Note ${n}`);
    writeFiles(dir, files);
  });
  const quiet = branch('quiet', () => writeFiles(dir, { 'README.md': lines('# Shop', '', 'A quiet change.') }));
  const moved = branch('moved', () => {
    git(['mv', 'test/api.test.js', 'test/api.spec.js']);
    git(['mv', '.github/workflows/ci.yml', '.github/workflows/test.yml']);
  });
  git(['checkout', '-q', 'main']);
  return { dir, refs: { main, flags, wide, quiet, moved } };
}
