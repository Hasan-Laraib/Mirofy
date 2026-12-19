// A two-commit repository for the architecture delta rows (6.40-6.42).
//
// Base: api -> store, legacy -> store, web -> api.
// Head: legacy is deleted, cli -> api is new, and web gains a second file
// importing api, so that relationship's evidence changes.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function deltaFixtureRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-delta-repo-'));
  const repo = path.join(dir, 'shop');
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  };
  const git = (...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, stdio: 'ignore' });
  fs.mkdirSync(repo, { recursive: true });
  write('src/store/repo.mjs', 'export const save = () => 1;\n');
  write('src/api/index.mjs', "import { save } from '../store/repo.mjs';\nexport const handle = () => save();\n");
  write('src/legacy/old.mjs', "import { save } from '../store/repo.mjs';\nexport const old = save;\n");
  write('src/web/app.mjs', "import { handle } from '../api/index.mjs';\nexport const app = handle;\n");
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'base');
  fs.rmSync(path.join(repo, 'src/legacy'), { recursive: true });
  write('src/cli/main.mjs', "import { handle } from '../api/index.mjs';\nhandle();\n");
  write('src/web/routes.mjs', "import { handle } from '../api/index.mjs';\nexport const routes = [handle];\n");
  git('add', '-A');
  git('commit', '-qm', 'head');
  return { dir, repo };
}
