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
import { assertTestsUnquoted, expandTests, quoteForShell, runProof, unquotable } from '../../explain/src/proof.mjs';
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
  const command = `node -e "require('fs').writeFileSync('${marker}', String(process.pid)); setTimeout(() => {}, 60000)"`;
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
  const pid = Number(fs.readFileSync(marker, 'utf8'));
  assert.throws(() => process.kill(pid, 0), (error) => /** @type {any} */ (error).code === 'ESRCH', 'the test command was stopped with the run');
  assert.deepEqual(fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith(`mirofy-${result.pid}-`)), [], 'no temporary checkout directory is left');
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

test('[6.85] a {tests} the user wrapped in quotes is refused, because quoting it would undo the path quoting', () => {
  /** @type {Array<[string, NodeJS.Platform]>} */
  const refused = [
    ['echo "{tests}"', 'linux'], ["echo '{tests}'", 'linux'], ['echo "a {tests} b"', 'linux'], ["echo \"it's\" '{tests}'", 'linux'],
    ['echo "{tests}"', 'win32'], ['echo "x" "{tests}"', 'win32'],
    // Escapes and substitutions before the token desync a flat quote scan, so they are refused outright.
    ['echo "\\{tests}"', 'linux'], ['echo \\{tests}', 'linux'], ['echo "$(echo " {tests} ")"', 'linux'],
    ["echo $'\\' {tests}'", 'linux'], ['echo `echo` {tests}', 'linux'], ['echo ^" "{tests}', 'win32'],
  ];
  /** @type {Array<[string, NodeJS.Platform]>} */
  const allowed = [
    ['node x {tests}', 'linux'], ['echo "a" {tests}', 'linux'], ["echo 'a' {tests} \"b\"", 'linux'], ['echo "it\'s" {tests}', 'linux'],
    ['echo "a" {tests}', 'win32'], ["echo 'a' {tests}", 'win32'], ['node x', 'linux'], ['echo "a"{tests}', 'linux'],
    ['node test\\run.js {tests}', 'win32'],
  ];
  for (const [command, platform] of refused) {
    assert.throws(() => assertTestsUnquoted(command, platform), (error) => error instanceof ChangeSetError && /quote/.test(/** @type {Error} */ (error).message), `${platform}: ${command}`);
  }
  for (const [command, platform] of allowed) assert.doesNotThrow(() => assertTestsUnquoted(command, platform), `${platform}: ${command}`);
});

test('[6.85] mirofy lanes --prove refuses a quoted {tests} with exit 2 before any checkout', () => {
  const before = worktrees();
  const result = spawnSync(process.execPath, [CLI, 'lanes', '--repo', dir, 'docs', 'report', '--base', 'main', '--prove', 'echo "{tests}"'], { encoding: 'utf8' });
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stderr, /\{tests\}/);
  assert.match(result.stderr, /quote/);
  assert.equal(worktrees(), before);
});

test('[6.86] a link failure or failed setup says the command did not run, with the setup that failed', async () => {
  const setup = `node -e "console.error('SETUPMSG'); process.exit(3)"`;
  const command = `node -e "process.exit(0)"`;
  const { report } = await lanesForRepository(dir, { refs: ['docs', 'report'], base: 'main', prove: { command, setup } });
  const side = pairOf(report, 'docs', 'report').proof.a;
  assert.equal(side.outcome, 'setup-failed');
  assert.equal(side.ran, false);
  assert.deepEqual({ ...side.setup, command: undefined }, { command: undefined, ran: true, exitCode: 3 });
  assert.equal(side.setup.command, setup);
  const text = renderLanesText(report);
  assert.match(text, /setup `node -e [^\n]*` failed \(exit 3\) in the [^\n]*; `node -e "process\.exit\(0\)"` not run/);
  assert.doesNotMatch(text, /ran `node -e "process\.exit\(0\)"`/);
  assert.match(text, /SETUPMSG/);
  const markdown = renderLanesMarkdown(report);
  assert.match(markdown, /<details>[^]*SETUPMSG[^]*<\/details>/);
  assert.match(markdown, /not run/);
});

test('[6.86] text and Markdown show the tail of a failing run, and only of a failing run', async () => {
  const failing = `node -e "console.error('BOOM-LINE'); process.exit(1)"`;
  const { report } = await lanesForRepository(dir, { refs: ['docs', 'report'], base: 'main', prove: { command: failing } });
  assert.equal(pairOf(report, 'docs', 'report').proof.a.outcome, 'fail');
  assert.match(renderLanesText(report), /BOOM-LINE/);
  assert.match(renderLanesMarkdown(report), /<details>[^]*BOOM-LINE[^]*```[^]*<\/details>/);
  const passing = await lanesForRepository(dir, { refs: ['docs', 'report'], base: 'main', prove: { command: `node -e "console.log('PASS-' + 'OUT')"` } });
  assert.doesNotMatch(renderLanesText(passing.report), /PASS-OUT/);
  assert.doesNotMatch(renderLanesMarkdown(passing.report), /PASS-OUT/);
});

test('[6.86] the tail is the last 40 lines however much the command prints', async () => {
  const command = `node -e "for (let i = 0; i < 200000; i++) console.log('line ' + i)"`;
  const result = await runProof(dir, refs.docs, { command }, { tests: null });
  assert.equal(result.outcome, 'pass');
  assert.equal(result.tail.length, 40);
  assert.equal(result.tail.at(-1), 'line 199999');
  assert.equal(result.tail[0], 'line 199960');
});

test('[6.86] runProof refuses a timeout that is not a positive number', async () => {
  for (const timeoutSeconds of /** @type {any[]} */ ([0, -1, Number.NaN, Number.POSITIVE_INFINITY, 'soon'])) {
    await assert.rejects(runProof(dir, refs.docs, { command: 'node -v', timeoutSeconds }, { tests: null }), ChangeSetError, String(timeoutSeconds));
  }
});

test('[6.85] runProof skips a state whose test path cmd.exe cannot quote, and runs it where it can', async () => {
  const result = await runProof(dir, refs.docs, { command: 'node -e "process.exit(0)" {tests}' }, { tests: ['test/a%b.test.js'] });
  if (process.platform === 'win32') {
    assert.equal(result.outcome, 'skipped');
    assert.equal(result.ran, false);
    assert.match(result.tail[0], /cannot be passed to the shell safely/);
  } else {
    assert.equal(result.outcome, 'pass');
    assert.equal(result.ran, true);
  }
});

test('[6.82] the views name hubs as merge-last or single-owner files and mark pairs that need a rebase', async () => {
  const { report } = await lanesForRepository(dir, { refs: ['rename', 'report'], base: 'main' });
  assert.equal(pairOf(report, 'rename', 'report').verdict, 'breaks-together');
  const text = renderLanesText(report);
  assert.match(text, /Merge order: [^\n]*\n[^\n]*rename \+ report[^\n]*merge one, rebase the other, re-run/);
  assert.match(renderLanesMarkdown(report), /\*\*Merge order:\*\*[^\n]*\n\n[^\n]*`rename` \+ `report`[^\n]*merge one, rebase the other, re-run/);
  const hubs = await lanesForRepository(dir, { refs: ['hub-a', 'hub-b'], base: 'main' });
  assert.match(renderLanesText(hubs.report), /merge last or give to a single owner/);
  assert.match(renderLanesMarkdown(hubs.report), /merge last or give to a single owner/);
});

test('[6.87] --test-pattern names which files count as tests, so {tests} expands to them instead of skipping', async () => {
  const command = 'node -e "process.exit(process.argv.slice(1).join() === \'src/report.js\' ? 0 : 3)" {tests}';
  const none = await lanesForRepository(dir, { refs: ['docs', 'report'], base: 'main', prove: { command } });
  assert.equal(pairOf(none.report, 'docs', 'report').proof.b.outcome, 'skipped', 'by default src/report.js is not a test');
  assert.equal(none.report.testPatterns, undefined, 'no flag, no new top-level field');
  const given = await lanesForRepository(dir, { refs: ['docs', 'report'], base: 'main', testPatterns: ['src/report.js'], prove: { command } });
  const pair = pairOf(given.report, 'docs', 'report');
  assert.equal(pair.proof.a.outcome, 'skipped', 'docs reaches no file the pattern names');
  assert.equal(pair.proof.b.outcome, 'pass');
  assert.equal(pair.proof.b.ran, true);
  assert.equal(pair.proof.merge.outcome, 'pass');
  assert.deepEqual(given.report.testPatterns, ['src/report.js']);
  assert.deepEqual(given.report.proof.testPatterns, ['src/report.js']);
  assert.ok(none.report.proof.testPatterns.includes('**/*.test.*'), 'the default patterns used are reported');
  assert.equal(worktrees(), 1);
});

test('[6.87] mirofy lanes --test-pattern is repeatable, listed in usage, and refuses a missing value with exit 2', () => {
  const run = (...args) => spawnSync(process.execPath, [CLI, 'lanes', '--repo', dir, 'docs', 'report', '--base', 'main', ...args], { encoding: 'utf8' });
  const bad = run('--test-pattern');
  assert.equal(bad.status, 2, bad.stdout + bad.stderr);
  assert.match(bad.stderr, /--test-pattern needs a value/);
  const ok = run('--test-pattern', 'src/report.js', '--test-pattern', 'docs/**', '--json');
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(JSON.parse(ok.stdout).testPatterns, ['src/report.js', 'docs/**']);
  const help = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' });
  assert.match(help.stdout + help.stderr, /lanes [^\n]*--test-pattern/);
});
