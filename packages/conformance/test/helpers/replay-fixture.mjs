// A local bare repository standing in for a hosted one, for Replay tests.
// `main` has a base commit and a later fix; four branches stand for merged pull
// requests (branch `pr-<n>`), built with fixed dates and identities:
//   #1 and #2 both change shared.js (a same-file pair; #2 reworks it after #1 merged,
//      and main gets a fix touching shared.js within a week of #2 merging);
//   #5 and #6 both change x.js; #5 was merged into main with a real merge commit and #6
//      then merged main into itself, so neither head differs from main by merge-base alone;
//   #3 changes m.js and #4 adds consumer.js importing m.js (no shared file: coupled).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const FIXTURE_NOW = new Date('2026-03-20T00:00:00Z');

const pull = (number, createdAt, mergedAt, mergeCommitSha) => ({
  number, title: `pull ${number}`, url: `https://example.test/pull/${number}`, createdAt, mergedAt, baseRef: 'main',
  ...(mergeCommitSha ? { mergeCommitSha } : {}),
});

/** @param {string} tmpDir an existing directory to build under */
export function makeReplayFixture(tmpDir) {
  const work = path.join(tmpDir, 'replay-work');
  const bare = path.join(tmpDir, 'replay-origin.git');
  fs.mkdirSync(work, { recursive: true });
  const emptyConfig = path.join(tmpDir, 'replay-gitconfig');
  fs.writeFileSync(emptyConfig, '');
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyConfig,
    GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  };
  const git = (args, extra = {}) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args],
    { cwd: work, env: { ...env, ...extra }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (files) => {
    for (const [file, content] of Object.entries(files)) fs.writeFileSync(path.join(work, file), content);
  };
  const commit = (message, date) => {
    git(['add', '-A']);
    git(['commit', '-q', '-m', message], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
  };
  const branch = (name, date, build) => {
    git(['checkout', '-q', '-b', name, 'main']);
    build();
    commit(`feat: ${name}`, date);
    git(['checkout', '-q', 'main']);
  };
  const xfile = (a, b) => `export const a = ${a};\nexport const filler = 0;\nexport const b = ${b};\n`;
  const shared = (one, two) => `export const one = ${one};\nexport const filler = 0;\nexport const two = ${two};\n`;

  git(['init', '-q', '-b', 'main']);
  write({
    'shared.js': shared(1, 2),
    'm.js': 'export const m = 1;\n',
    'x.js': xfile(1, 2),
    'package.json': '{"type":"module"}\n',
  });
  commit('chore: base', '2026-03-01T12:00:00Z');

  branch('pr-1', '2026-03-03T12:00:00Z', () => write({ 'shared.js': shared(10, 2) }));
  // #2 has a first commit before #1 merged and a revision after it (the rework).
  branch('pr-2', '2026-03-04T12:00:00Z', () => write({ 'shared.js': shared(1, 20) }));
  git(['checkout', '-q', 'pr-2']);
  write({ 'shared.js': `${shared(1, 20)}// revised after #1 merged\n` });
  commit('fix: revise pr-2', '2026-03-05T18:00:00Z');
  git(['checkout', '-q', 'main']);
  branch('pr-3', '2026-03-11T12:00:00Z', () => write({ 'm.js': 'export const m = 2;\n' }));
  branch('pr-4', '2026-03-12T12:00:00Z', () => write({ 'consumer.js': "import { m } from './m.js';\nexport const n = m + 1;\n" }));

  // The follow-up on the default branch: after #2 merged, touching shared.js.
  write({ 'shared.js': shared(10, 20) });
  commit('fix: reconcile shared.js', '2026-03-07T12:00:00Z');
  const reconcile = git(['rev-parse', 'HEAD']).trim();

  // #5 and #6 branch from main as it stands; #5 merges with a merge commit, then #6 merges main in.
  branch('pr-5', '2026-03-15T12:00:00Z', () => write({ 'x.js': xfile(10, 2) }));
  branch('pr-6', '2026-03-16T12:00:00Z', () => write({ 'x.js': xfile(1, 20) }));
  const merge = (args, date) => git(['merge', '-q', '--no-ff', ...args], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
  merge(['-m', 'Merge pull request 5', 'pr-5'], '2026-03-17T12:00:00Z');
  const merge5 = git(['rev-parse', 'HEAD']).trim();
  git(['checkout', '-q', 'pr-6']);
  merge(['-m', 'Merge main into pr-6', 'main'], '2026-03-18T12:00:00Z');
  git(['checkout', '-q', 'main']);
  merge(['-m', 'Merge pull request 6', 'pr-6'], '2026-03-19T12:00:00Z');
  const merge6 = git(['rev-parse', 'HEAD']).trim();
  const shas = {
    reconcile,
    pr5Head: git(['rev-parse', 'pr-5']).trim(),
    pr6Head: git(['rev-parse', 'pr-6']).trim(),
    pr6Before: git(['rev-parse', 'pr-6^1']).trim(),
  };

  execFileSync('git', ['clone', '-q', '--bare', work, bare], { env, stdio: 'ignore' });

  return {
    url: bare,
    shas,
    pulls: [
      pull(1, '2026-03-02T00:00:00Z', '2026-03-05T12:00:00Z'),
      pull(2, '2026-03-03T00:00:00Z', '2026-03-06T12:00:00Z'),
      pull(3, '2026-03-10T00:00:00Z', '2026-03-13T12:00:00Z'),
      pull(4, '2026-03-11T00:00:00Z', '2026-03-14T12:00:00Z'),
      pull(5, '2026-03-15T00:00:00Z', '2026-03-17T12:00:00Z', merge5),
      pull(6, '2026-03-16T00:00:00Z', '2026-03-19T12:00:00Z', merge6),
    ],
    /** Stand-in for GitHub's pull/<n>/head: the branch `pr-<n>`. Null when it does not exist. */
    fetchHead(dir, number) {
      const ref = `refs/mirofy/tmp/pr-${number}`;
      try {
        execFileSync('git', ['fetch', '-q', 'origin', `+refs/heads/pr-${number}:${ref}`], { cwd: dir, env, stdio: 'ignore' });
        return ref;
      } catch {
        return null;
      }
    },
  };
}
