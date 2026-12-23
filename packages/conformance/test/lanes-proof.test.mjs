// Rows 6.85-6.86. `lanes --prove` runs the user's own command on each side and
// on the merge. The fixture is helpers/lanes-fixture.mjs.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeLanesFixture } from './helpers/lanes-fixture.mjs';
import { lanesForRepository } from '../../explain/src/lanes-repo.mjs';
import { ChangeSetError } from '../../explain/src/git-history.mjs';
import { expandTests, quoteForShell, unquotable } from '../../explain/src/proof.mjs';
import { renderLanesText, renderLanesMarkdown } from '../../explain/src/lanes-view.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-proof-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const { dir, refs } = makeLanesFixture(tmp);
const CLI = fileURLToPath(new URL('../../core/bin/mirofy.mjs', import.meta.url));
const pairOf = (report, a, b) => report.pairs.find((p) => p.a === a && p.b === b);
const worktrees = () => execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: dir, encoding: 'utf8' })
  .split('\n').filter((l) => l.startsWith('worktree ')).length;

test('[6.85] proof shows rename and report break together: each passes alone, the merge fails', async () => {
  const { report } = await lanesForRepository(dir, { refs: ['rename', 'report'], base: 'main', prove: { command: 'node test/run.js' } });
  const pair = pairOf(report, 'rename', 'report');
  assert.equal(pair.proof.a.outcome, 'pass');
  assert.equal(pair.proof.b.outcome, 'pass');
  assert.equal(pair.proof.merge.outcome, 'fail');
  assert.equal(pair.proof.merge.ran, true);
  assert.ok(pair.proof.merge.tail.some((line) => /math\.js/.test(line)), pair.proof.merge.tail.join('\n'));
  assert.equal(pair.verdict, 'breaks-together');
  assert.equal(pair.together.proof, true);
  assert.equal(report.proof.command, 'node test/run.js');
  assert.ok(report.proof.runs.length >= 3);
  assert.ok(report.proof.runs.every((run) => !run.checkout.includes(tmp) && /temporary checkout of [0-9a-f]{12}/.test(run.checkout)));
  const text = renderLanesText(report);
  assert.match(text, /node test\/run\.js/);
  assert.match(text, /A: pass/);
  assert.match(text, /merge: fail/);
  assert.match(renderLanesMarkdown(report), /\| A \| B \| merge \|/);
  assert.equal(worktrees(), 1);
});

test('[6.85] proof skips a side that reaches no tests instead of running the command with no arguments', async () => {
  const { report } = await lanesForRepository(dir, { refs: ['docs', 'rename'], base: 'main', prove: { command: 'node test/run.js {tests}' } });
  const pair = pairOf(report, 'docs', 'rename');
  for (const side of [pair.proof.a, pair.proof.b, pair.proof.merge]) {
    assert.equal(side.outcome, 'skipped');
    assert.equal(side.ran, false);
  }
  assert.equal(report.proof.runs.every((run) => run.ran === false), true);
});

test('[6.85] {tests} expands to the given paths, each quoted for the platform shell', () => {
  assert.equal(expandTests('run {tests} --x', ['a/b.test.js', 'my dir/c.test.js', 'a&b|c^d.test.js'], 'win32'), 'run "a/b.test.js" "my dir/c.test.js" "a&b|c^d.test.js" --x');
  // cmd.exe has no escape for a quote inside quotes and expands %NAME% even within them: refuse, never escape.
  for (const bad of ['test/a"&echo INJECTED&"b.test.js', 'test/%PATHEXT%.test.js', 'test/a!b.test.js', 'test/a\nb.test.js']) {
    assert.throws(() => quoteForShell(bad, 'win32'), TypeError, bad);
    assert.notEqual(unquotable(bad, 'win32'), null, bad);
  }
  assert.equal(unquotable('test/a"b%c.test.js', 'linux'), null);
  assert.equal(expandTests('run {tests}', ['a"b.test.js'], 'linux'), "run 'a\"b.test.js'");
  assert.equal(expandTests('run {tests}', ["it's/d.test.js", 'e.test.js'], 'linux'), "run 'it'\\''s/d.test.js' 'e.test.js'");
  assert.equal(expandTests('run', ['x'], 'linux'), 'run');
  assert.equal(quoteForShell('a b', 'win32'), '"a b"');
});

test('[6.86] a shared directory survives the run with its contents intact', async () => {
  const share = path.join(dir, 'vendor-share');
  fs.mkdirSync(share, { recursive: true });
  fs.writeFileSync(path.join(share, 'keep.txt'), 'precious bytes\n');
  try {
    const command = `node -e "process.exit(require('fs').existsSync('vendor-share/keep.txt') ? 0 : 1)"`;
    const { report, warnings } = await lanesForRepository(dir, { refs: ['docs', 'report'], base: 'main', prove: { command, share: ['vendor-share'] } });
    const pair = pairOf(report, 'docs', 'report');
    assert.equal(pair.proof.a.outcome, 'pass', 'the command saw the shared directory through the link');
    assert.equal(fs.readFileSync(path.join(share, 'keep.txt'), 'utf8'), 'precious bytes\n');
    assert.deepEqual(warnings, []);
    assert.equal(worktrees(), 1);
    await assert.rejects(lanesForRepository(dir, { refs: ['docs', 'report'], base: 'main', prove: { command, share: ['nope-dir'] } }), ChangeSetError);
    await assert.rejects(lanesForRepository(dir, { refs: ['docs', 'report'], base: 'main', prove: { command, share: ['..'] } }), ChangeSetError);
  } finally {
    assert.equal(fs.readFileSync(path.join(share, 'keep.txt'), 'utf8'), 'precious bytes\n');
    fs.rmSync(share, { recursive: true, force: true });
  }
});

test('[6.86] a command that runs past --timeout is stopped and reported as timeout', async () => {
  const marker = path.join(tmp, 'child.pid').replaceAll('\\', '/');
  const command = `node -e "require('fs').writeFileSync('${marker}', String(process.pid)); setTimeout(() => {}, 60000)"`;
  const started = Date.now();
  const { report } = await lanesForRepository(dir, { refs: ['docs', 'report'], base: 'main', prove: { command, timeoutSeconds: 2 } });
  const pair = pairOf(report, 'docs', 'report');
  assert.equal(pair.proof.a.outcome, 'timeout');
  assert.ok(Date.now() - started < 40000, 'stopped well before the command would have ended');
  const pid = Number(fs.readFileSync(marker, 'utf8'));
  assert.throws(() => process.kill(pid, 0), (error) => /** @type {any} */ (error).code === 'ESRCH', 'no stray node process is left');
  assert.equal(worktrees(), 1);
});

test('[6.86] mirofy lanes refuses --prove flags it cannot honour with exit 2', () => {
  const run = (...args) => spawnSync(process.execPath, [CLI, 'lanes', '--repo', dir, 'docs', 'report', '--base', 'main', ...args], { encoding: 'utf8' });
  /** @type {Array<[string[], RegExp]>} */
  const cases = [
    [['--timeout', '3'], /--prove/],
    [['--prove', 'node -v', '--timeout', '0'], /--timeout/],
    [['--prove', 'node -v', '--timeout', 'abc'], /--timeout/],
    [['--prove', 'node -v', '--share', 'nope-dir'], /nope-dir/],
  ];
  for (const [args, pattern] of cases) {
    const result = run(...args);
    assert.equal(result.status, 2, `${args.join(' ')}: ${result.stdout}${result.stderr}`);
    assert.match(result.stderr, pattern);
  }
  const ok = run('--prove', 'node -v', '--json');
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).pairs[0].proof.a.outcome, 'pass');
});

// A junction or symlink inside a checkout must never be followed by removal: the
// run is interrupted mid-command, or killed outright and pruned by the next run.
const scratchScript = (body) => {
  const file = path.join(tmp, `child-${Math.random().toString(36).slice(2)}.mjs`);
  const url = (rel) => new URL(rel, import.meta.url).href;
  fs.writeFileSync(file, `import fs from 'node:fs';
import path from 'node:path';
import { runProof } from ${JSON.stringify(url('../../explain/src/proof.mjs'))};
import { withRevisionCheckout } from ${JSON.stringify(url('../../explain/src/git-history.mjs'))};
${body}`);
  return file;
};
const withShare = (fn) => async () => {
  const share = path.join(dir, 'vendor-share');
  fs.mkdirSync(share, { recursive: true });
  fs.writeFileSync(path.join(share, 'keep.txt'), 'precious bytes\n');
  try { await fn(); } finally {
    assert.equal(fs.readFileSync(path.join(share, 'keep.txt'), 'utf8'), 'precious bytes\n');
    fs.rmSync(share, { recursive: true, force: true });
  }
};

test('[6.86] an interrupt in the middle of a run leaves the shared directory intact', withShare(async () => {
  const marker = path.join(tmp, 'sigint.marker').replaceAll('\\', '/');
  const command = `node -e "require('fs').writeFileSync('${marker}', 'x'); setTimeout(() => {}, 60000)"`;
  const script = scratchScript(`
const run = runProof(${JSON.stringify(dir)}, ${JSON.stringify(refs.docs)}, { command: ${JSON.stringify(command)}, share: ['vendor-share'] }, { tests: null });
run.catch(() => {});
while (!fs.existsSync(${JSON.stringify(marker)})) await new Promise((r) => setTimeout(r, 50));
process.emit('SIGINT', 'SIGINT');
await new Promise((r) => setTimeout(r, 5000));
`);
  const result = spawnSync(process.execPath, [script], { encoding: 'utf8', timeout: 60000 });
  assert.equal(result.status, 130, result.stdout + result.stderr);
  assert.equal(worktrees(), 1);
}));

test('[6.86] a stale checkout that still holds a link is pruned without touching the linked directory', withShare(async () => {
  const script = scratchScript(`
await withRevisionCheckout(${JSON.stringify(dir)}, ${JSON.stringify(refs.docs)}, async (root) => {
  const link = path.join(root, 'vendor-share');
  fs.symlinkSync(${JSON.stringify(path.join(dir, 'vendor-share'))}, link, process.platform === 'win32' ? 'junction' : 'dir');
  process.kill(process.pid, 'SIGKILL');
  await new Promise((r) => setTimeout(r, 5000));
});
`);
  spawnSync(process.execPath, [script], { encoding: 'utf8', timeout: 60000 });
  assert.equal(worktrees(), 2, 'the killed run left its registered checkout behind');
  const { warnings } = await lanesForRepository(dir, { refs: ['docs', 'report'], base: 'main', prove: { command: 'node -v' } });
  assert.deepEqual(warnings, []);
  assert.equal(worktrees(), 1);
}));
