// `mirofy guard` as a hook runs it: one event on stdin, the answer on stdout,
// exit 0 always; and `guard install|uninstall` against a real repository.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fixtureEnv } from './helpers/receipt-fixture.mjs';
import { guardDecision } from '../../explain/src/guard.mjs';
import { DEFAULT_POLICY } from '../../explain/src/gate-policy.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-guard-test-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const env = fixtureEnv(tmp);
const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../core/bin/mirofy.mjs');

let repos = 0;
function makeRepo(files = {}) {
  repos += 1;
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(tmp, `repo-${repos}-`)));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, env });
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  return dir;
}

const guard = (cwd, args, input) => spawnSync(process.execPath, [cli, 'guard', ...args], { cwd, env, encoding: 'utf8', input });
const claudeWrite = (dir, file, content) => JSON.stringify({ session_id: 's', cwd: dir, hook_event_name: 'PreToolUse',
  tool_name: 'Write', tool_input: { file_path: path.join(dir, file), content } });

test('a skip written by the agent is denied in its format; a clean write says nothing', () => {
  const dir = makeRepo();
  const denied = guard(dir, ['--agent', 'claude'], claudeWrite(dir, 'src/a.test.ts', "it.skip('a', () => {});\n"));
  assert.equal(denied.status, 0, denied.stderr);
  const answer = JSON.parse(denied.stdout);
  assert.equal(answer.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(answer.hookSpecificOutput.permissionDecisionReason, /^Mirofy guard: A test skipped or focused — "it\.skip\(" at src\/a\.test\.ts:1\./);
  const clean = guard(dir, ['--agent', 'claude'], claudeWrite(dir, 'src/a.ts', 'export const a = 1;\n'));
  assert.deepEqual([clean.status, clean.stdout, clean.stderr], [0, '', '']);
});

test('a Write over a file that exists is judged against the file on disk, never through a link', (t) => {
  const old = "it.skip('old', () => {});\nit('a', () => {});\n";
  const dir = makeRepo({ 'src/a.test.js': old });
  const same = guard(dir, ['--agent', 'claude'], claudeWrite(dir, 'src/a.test.js', `${old}it('b', () => {});\n`));
  assert.deepEqual([same.status, same.stdout, same.stderr], [0, '', '']);
  const added = guard(dir, ['--agent', 'claude'], claudeWrite(dir, 'src/a.test.js', `${old}it.skip('b', () => {});\n`));
  assert.match(JSON.parse(added.stdout).hookSpecificOutput.permissionDecisionReason, /src\/a\.test\.js:3/);

  // A link is treated as no file: the whole content is judged.
  const outside = path.join(tmp, `outside-${repos}.js`);
  fs.writeFileSync(outside, old);
  try {
    fs.symlinkSync(outside, path.join(dir, 'src', 'link.test.js'));
  } catch (error) {
    t.skip(`no symbolic links here: ${error.code}`);
    return;
  }
  const linked = guard(dir, ['--agent', 'claude'], claudeWrite(dir, 'src/link.test.js', old));
  assert.equal(JSON.parse(linked.stdout).hookSpecificOutput.permissionDecision, 'deny');
});

test('the policy in the working tree is read and cited', () => {
  const policy = `${JSON.stringify({ protect: [{ path: 'infra/**', because: 'Production.' }] }, null, 2)}\n`;
  const dir = makeRepo({ 'mirofy-gate.json': policy });
  const out = guard(path.join(dir), ['--agent', 'gemini'], JSON.stringify({ cwd: dir, hook_event_name: 'BeforeTool',
    tool_name: 'write_file', tool_input: { file_path: path.join(dir, 'infra', 'main.tf'), content: 'x' } }));
  assert.equal(out.status, 0, out.stderr);
  const answer = JSON.parse(out.stdout);
  assert.equal(answer.decision, 'deny');
  assert.match(answer.reason, /Production\. \(policy mirofy-gate\.json:3\)$/);
  // Editing the policy itself is always denied.
  const self = guard(dir, ['--agent', 'claude'], claudeWrite(dir, 'mirofy-gate.json', '{}'));
  assert.match(JSON.parse(self.stdout).hookSpecificOutput.permissionDecisionReason, /gate's own files/);
});

test('malformed, empty and unknown events are allowed with one line on stderr', () => {
  const dir = makeRepo();
  for (const input of ['{not json', '', JSON.stringify({ tool_name: 'Read', tool_input: { file_path: 'x' } })]) {
    const out = guard(dir, ['--agent', 'claude'], input);
    assert.equal(out.status, 0);
    assert.equal(out.stdout, '');
    assert.equal(out.stderr.trim().split('\n').length, 1, out.stderr);
    assert.match(out.stderr, /^mirofy guard: allowed /);
  }
});

test('an invalid policy fails open and says why; failClosed denies a malformed event', () => {
  const bad = makeRepo({ 'mirofy-gate.json': '{"block": ["no-such-check"]}' });
  const open = guard(bad, ['--agent', 'claude'], claudeWrite(bad, 'src/a.test.ts', 'it.skip('));
  assert.deepEqual([open.status, open.stdout], [0, '']);
  assert.match(open.stderr, /^mirofy guard: allowed because the guard failed: mirofy-gate\.json: unknown check \\"no-such-check\\"/);

  const closed = makeRepo({ 'mirofy-gate.json': '{"guard": {"failClosed": true}}' });
  const out = guard(closed, ['--agent', 'cursor'], '{not json');
  assert.equal(out.status, 0);
  const answer = JSON.parse(out.stdout);
  assert.equal(answer.permission, 'deny');
  assert.match(answer.agent_message, /^Mirofy guard: denied because the guard failed: /);
});

test('shell events for codex and copilot (camelCase) are denied in their formats', () => {
  const dir = makeRepo();
  const codex = guard(dir, ['--agent', 'codex'], JSON.stringify({ cwd: dir, tool_name: 'Bash', tool_input: { command: 'git commit --no-verify -m x' } }));
  assert.equal(JSON.parse(codex.stdout).hookSpecificOutput.permissionDecision, 'deny');
  const copilot = guard(dir, ['--agent', 'copilot'], JSON.stringify({ cwd: dir, toolName: 'bash', toolArgs: JSON.stringify({ command: 'npm install expresss' }) }));
  const answer = JSON.parse(copilot.stdout);
  assert.equal(answer.permissionDecision, 'deny');
  assert.match(answer.permissionDecisionReason, /looks like express/);
});

test('a 5 MB event is read; 200 KB is decided within budget', () => {
  const dir = makeRepo();
  const big = guard(dir, ['--agent', 'claude'], claudeWrite(dir, 'src/big.ts', `${'const x = 1;\n'.repeat(400000)}// @ts-ignore\n`));
  assert.equal(big.status, 0, big.stderr);
  assert.match(JSON.parse(big.stdout).hookSpecificOutput.permissionDecisionReason, /src\/big\.ts:400001/);

  const content = 'export const value = compute(alpha, beta, gamma);\n'.repeat(4200);
  const events = [{ action: 'write', path: path.join(dir, 'src', 'a.test.ts'), added: content, command: null, cwd: dir }];
  const started = process.hrtime.bigint();
  const out = guardDecision({ policy: globalThis.structuredClone(DEFAULT_POLICY), events, repoRoot: dir });
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  assert.equal(out.decision, 'allow');
  assert.ok(ms < 1000, `took ${ms} ms`);
  console.log(`# guardDecision on ${content.length} characters: ${ms.toFixed(1)} ms (budget 300 ms)`);
});

test('fix round 1: started in a subdirectory, the policy at the top still judges', () => {
  const policy = `${JSON.stringify({ protect: [{ path: 'infra/**', because: 'Production.' }] }, null, 2)}\n`;
  const dir = makeRepo({ 'mirofy-gate.json': policy, 'pkg/index.js': 'x\n' });
  const out = guard(path.join(dir, 'pkg'), ['--agent', 'claude'], claudeWrite(dir, 'infra/main.tf', 'x'));
  assert.equal(out.status, 0, out.stderr);
  assert.match(JSON.parse(out.stdout).hookSpecificOutput.permissionDecisionReason, /Production\. \(policy mirofy-gate\.json:3\)$/);
});

/** Another name for `target`: a junction on Windows, a directory link elsewhere; null where neither can be made. */
function otherName(target) {
  const alias = path.join(tmp, `alias-${repos}-${Math.random().toString(36).slice(2, 8)}`);
  try {
    if (process.platform === 'win32') execFileSync('cmd', ['/c', 'mklink', '/J', alias, target], { stdio: 'ignore' });
    else fs.symlinkSync(target, alias, 'dir');
    return fs.existsSync(path.join(alias, '.git')) ? alias : null;
  } catch {
    return null;
  }
}

test('fix round 1: a repository reached through another name for its path is still judged', (t) => {
  const policy = `${JSON.stringify({ protect: [{ path: 'infra/**', because: 'Production.' }] }, null, 2)}\n`;
  const dir = makeRepo({ 'mirofy-gate.json': policy, 'src/keep.js': 'x\n' });
  const alias = otherName(dir);
  if (!alias) { t.skip('neither a junction nor a directory link can be made here'); return; }
  const event = (file, content) => JSON.stringify({ cwd: alias, tool_name: 'Write', tool_input: { file_path: path.join(alias, file), content } });
  for (const cwd of [alias, dir]) {
    const skip = guard(cwd, ['--agent', 'claude'], event('src/a.test.ts', "it.skip('a', () => {});\n"));
    assert.match(skip.stdout, /src\/a\.test\.ts:1/, `${cwd}: ${skip.stderr}`);
    const infra = guard(cwd, ['--agent', 'claude'], event('infra/new/main.tf', 'x'));
    assert.match(infra.stdout, /Production\./, `${cwd}: ${infra.stderr}`);
    const shell = guard(cwd, ['--agent', 'claude'], JSON.stringify({ cwd: alias, tool_name: 'Bash',
      tool_input: { command: `rm ${path.join(alias, 'src', 'a.test.ts')}` } }));
    assert.match(shell.stdout, /Test files deleted/, `${cwd}: ${shell.stderr}`);
  }
});

test('fix round 1: argument errors fail open with one stderr line and exit 0', () => {
  const dir = makeRepo();
  for (const args of [['--agent', 'nobody'], ['--agent', 'claude', '--bogus'], [], ['--agent']]) {
    const out = guard(dir, args, claudeWrite(dir, 'src/a.test.ts', 'it.skip('));
    assert.equal(out.status, 0, args.join(' '));
    assert.equal(out.stdout, '');
    assert.equal(out.stderr.trim().split('\n').length, 1, out.stderr);
    assert.match(out.stderr, /^mirofy guard: allowed because /);
  }
});

test('fix round 1: a build missing the guard\'s modules fails open', () => {
  const core = path.resolve(path.dirname(cli), '..');
  const copy = path.join(tmp, `broken-${repos}`, 'core');
  for (const file of ['bin/mirofy.mjs', 'package.json', 'renderers/shared/diagram-types.mjs']) {
    fs.mkdirSync(path.dirname(path.join(copy, file)), { recursive: true });
    fs.copyFileSync(path.join(core, file), path.join(copy, file));
  }
  const dir = makeRepo();
  const out = spawnSync(process.execPath, [path.join(copy, 'bin/mirofy.mjs'), 'guard', '--agent', 'claude'],
    { cwd: dir, env, encoding: 'utf8', input: claudeWrite(dir, 'src/a.test.ts', 'it.skip(') });
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout, '');
  assert.match(out.stderr, /^mirofy guard: allowed because the guard failed: .*guard/);
});

test('fix round 1: an event over the size limit is refused while it is read, and allowed', () => {
  const dir = makeRepo();
  const out = spawnSync(process.execPath, [cli, 'guard', '--agent', 'claude'],
    { cwd: dir, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
      input: claudeWrite(dir, 'src/a.test.ts', `it.skip(${'x'.repeat(33 * 1024 * 1024)}`) });
  assert.equal(out.status, 0);
  assert.equal(out.stdout, '');
  assert.match(out.stderr, /^mirofy guard: allowed because the guard failed: the event is over the 33554432-byte limit/);
});

test('fix round 1: install refuses a directory at the file\'s path, and says what it wrote and what not', () => {
  const dir = makeRepo();
  fs.mkdirSync(path.join(dir, '.codex', 'hooks.json'), { recursive: true });
  const out = install(dir, ['install', '--agent', 'claude,codex,cursor']);
  assert.equal(out.status, 2);
  assert.match(out.stderr, /\.codex\/hooks\.json is a directory/);
  assert.match(out.stderr, /nothing written/);
  assert.ok(!fs.existsSync(path.join(dir, '.claude', 'settings.json')));
  assert.ok(!fs.existsSync(path.join(dir, '.cursor', 'hooks.json')));
});

const install = (dir, args) => spawnSync(process.execPath, [cli, 'guard', ...args], { cwd: dir, env, encoding: 'utf8' });

test('install writes each agent\'s file, merged and printed; uninstall takes back only its own', () => {
  const theirs = `${JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: './check.sh' }] }] } }, null, 2)}\n`;
  const dir = makeRepo({ '.claude/settings.json': theirs });
  const out = install(dir, ['install', '--agent', 'claude,codex,cursor,gemini,copilot,antigravity']);
  assert.equal(out.status, 0, out.stderr);
  for (const file of ['.claude/settings.json', '.codex/hooks.json', '.cursor/hooks.json', '.gemini/settings.json', '.github/hooks/mirofy-guard.json', '.agents/hooks.json']) {
    assert.match(out.stdout, new RegExp(`wrote ${file.replace(/[.]/g, '\\.')}`), file);
    assert.ok(fs.existsSync(path.join(dir, file)), file);
  }
  assert.match(out.stdout, /\/hooks/);
  const settings = JSON.parse(fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8'));
  assert.equal(settings.hooks.PreToolUse.length, 2);
  assert.match(settings.hooks.PreToolUse[1].hooks[0].command, /^npx -y mirofy-cli@[\w.-]+ guard --agent claude$/);

  const again = install(dir, ['install', '--agent', 'claude']);
  assert.match(again.stdout, /already runs the guard/);

  const removed = install(dir, ['uninstall', '--agent', 'claude,codex,cursor,gemini,copilot,antigravity']);
  assert.equal(removed.status, 0, removed.stderr);
  assert.equal(fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8'), theirs);
  assert.ok(!fs.existsSync(path.join(dir, '.codex/hooks.json')));
  assert.ok(!fs.existsSync(path.join(dir, '.github/hooks/mirofy-guard.json')));

  const custom = install(dir, ['install', '--agent', 'claude', '--command', 'node ./tools/mirofy.mjs']);
  assert.match(custom.stdout, /node \.\/tools\/mirofy\.mjs guard --agent claude/);
  assert.notEqual(install(dir, ['install', '--agent', 'claude', '--command', './run.sh']).status, 0);
  assert.notEqual(install(dir, ['install', '--agent', 'nobody']).status, 0);
});

const VERSION = JSON.parse(fs.readFileSync(path.join(path.dirname(cli), '..', 'package.json'), 'utf8')).version;

test('install --git writes a pre-push hook unless one exists, pinned to this version', () => {
  const dir = makeRepo();
  const out = install(dir, ['install', '--agent', 'claude', '--git']);
  assert.equal(out.status, 0, out.stderr);
  const hook = path.join(dir, '.git', 'hooks', 'pre-push');
  const text = fs.readFileSync(hook, 'utf8');
  assert.ok(text.includes(`run_mirofy() { npx -y mirofy-cli@${VERSION} "$@"; }`), text);
  assert.match(text, /run_mirofy gate --range "\$base\.\.\$local_sha" --ci/);
  assert.match(out.stdout, /pre-push/);
  const settings = JSON.parse(fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8'));
  assert.equal(settings.hooks.PreToolUse[0].hooks[0].command, `npx -y mirofy-cli@${VERSION} guard --agent claude`);

  const other = makeRepo({ '.git/hooks/pre-push': '#!/bin/sh\necho mine\n' });
  const kept = install(other, ['install', '--agent', 'claude', '--git']);
  assert.match(kept.stdout, /exists.*nothing written[\s\S]*run_mirofy gate --range/);
  assert.equal(fs.readFileSync(path.join(other, '.git/hooks/pre-push'), 'utf8'), '#!/bin/sh\necho mine\n');

  // Uninstall recognises its own entries whatever the version or --command was.
  const gone = install(dir, ['uninstall', '--agent', 'claude', '--git']);
  assert.equal(gone.status, 0, gone.stderr);
  assert.ok(!fs.existsSync(hook));
  assert.ok(!fs.existsSync(path.join(dir, '.claude/settings.json')));
  const custom = makeRepo();
  assert.equal(install(custom, ['install', '--agent', 'claude', '--git', '--command', 'node ./tools/mirofy.mjs']).status, 0);
  assert.equal(install(custom, ['uninstall', '--agent', 'claude', '--git']).status, 0);
  assert.ok(!fs.existsSync(path.join(custom, '.git', 'hooks', 'pre-push')));
});

const shMissing = spawnSync('sh', ['-c', 'exit 0'], { encoding: 'utf8' }).status !== 0;

test('the pre-push hook judges each range pushed: from the remote sha, a new branch from the default branch, no deletion', {
  skip: shMissing ? 'sh is not installed on this machine' : false,
}, () => {
  const dir = makeRepo({ 'a.txt': 'a\n' });
  const git = (...args) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim();
  git('add', '-A');
  git('commit', '-q', '-m', 'one');
  const one = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/main', one);
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'b\n');
  git('commit', '-q', '-am', 'two');
  const two = git('rev-parse', 'HEAD');
  // The runner echoes what it was asked to do, one line per call.
  const record = path.join(dir, 'mirofy-record.sh').split(path.sep).join('/');
  fs.writeFileSync(record, 'echo "called $*"\n');
  assert.equal(install(dir, ['install', '--agent', 'claude', '--git', '--command', `sh ${record}`]).status, 0);
  const zero = '0'.repeat(40);
  const unknown = 'f'.repeat(40);
  const stdin = [
    `refs/heads/main ${two} refs/heads/main ${one}`,
    `refs/heads/feature ${two} refs/heads/feature ${zero}`,
    `(delete) ${zero} refs/heads/old ${one}`,
    `refs/heads/other ${two} refs/heads/other ${unknown}`,
    '',
  ].join('\n');
  const run = spawnSync('sh', ['.git/hooks/pre-push', 'origin', 'https://example.invalid/r.git'],
    { cwd: dir, env, encoding: 'utf8', input: stdin });
  assert.equal(run.status, 0, run.stderr);
  const calls = run.stdout.trim().split('\n');
  assert.deepEqual(calls, [
    `called gate --range ${one}..${two} --ci`,
    `called gate --range ${one}..${two} --ci`,
    `called gate --range ${one}..${two} --ci`,
  ]);

  // MIROFY_ALLOW_GATE_CHANGES=1 lands a policy change on purpose; any other value does not.
  const push = (value) => spawnSync('sh', ['.git/hooks/pre-push', 'origin', 'x'],
    { cwd: dir, env: { ...env, MIROFY_ALLOW_GATE_CHANGES: value }, encoding: 'utf8', input: `refs/heads/main ${two} refs/heads/main ${one}\n` });
  assert.equal(push('1').stdout.trim(), `called gate --range ${one}..${two} --ci --allow-gate-changes`);
  assert.equal(push('true').stdout.trim(), `called gate --range ${one}..${two} --ci`);

  // A failing gate fails the push.
  fs.writeFileSync(record, 'exit 1\n');
  const blocked = spawnSync('sh', ['.git/hooks/pre-push', 'origin', 'x'],
    { cwd: dir, env, encoding: 'utf8', input: `refs/heads/main ${two} refs/heads/main ${one}\n` });
  assert.equal(blocked.status, 1);
});

// --- Final review fixes ---------------------------------------------------------

const claudeEvent = (dir, tool_name, tool_input) => JSON.stringify({ session_id: 's', cwd: dir, hook_event_name: 'PreToolUse', tool_name, tool_input });
const reasonOf = (out) => (out.stdout ? JSON.parse(out.stdout).hookSpecificOutput.permissionDecisionReason : null);

test('after guard install, the agent cannot empty, delete or overwrite the guard\'s own hook', () => {
  const dir = makeRepo();
  assert.equal(install(dir, ['install', '--agent', 'claude,copilot']).status, 0);
  const settings = path.join(dir, '.claude', 'settings.json');
  const text = fs.readFileSync(settings, 'utf8');
  const bypasses = [
    ['an empty Edit', claudeEvent(dir, 'Edit', { file_path: settings, old_string: text, new_string: '' })],
    ['rm', claudeEvent(dir, 'Bash', { command: 'rm .claude/settings.json' })],
    ["echo '{}' >", claudeEvent(dir, 'Bash', { command: "echo '{}' > .claude/settings.json" })],
    ['a Write', claudeWrite(dir, '.claude/settings.json', '{}\n')],
    ['the other agent\'s file', claudeEvent(dir, 'Bash', { command: 'rm .github/hooks/mirofy-guard.json' })],
  ];
  for (const [what, event] of bypasses) {
    const out = guard(dir, ['--agent', 'claude'], event);
    assert.equal(out.status, 0, out.stderr);
    assert.match(reasonOf(out) ?? '', /guard's own hook needs a person/, what);
  }
  // Without a guard entry, the same file is the repository's own business.
  const plain = makeRepo({ '.claude/settings.json': '{ "permissions": {} }\n' });
  for (const event of [claudeEvent(plain, 'Bash', { command: 'rm .claude/settings.json' }),
    claudeEvent(plain, 'Edit', { file_path: path.join(plain, '.claude', 'settings.json'), old_string: '{}', new_string: '' })]) {
    assert.deepEqual([guard(plain, ['--agent', 'claude'], event).stdout], ['']);
  }
});

test('the hook file is read without following a link', (t) => {
  const dir = makeRepo();
  const outside = path.join(tmp, `hook-outside-${repos}.json`);
  fs.writeFileSync(outside, '{ "hooks": { "PreToolUse": [{ "hooks": [{ "command": "npx -y mirofy-cli guard --agent claude" }] }] } }\n');
  fs.mkdirSync(path.join(dir, '.claude'));
  try {
    fs.symlinkSync(outside, path.join(dir, '.claude', 'settings.json'));
  } catch (error) {
    t.skip(`no symbolic links here: ${error.code}`);
    return;
  }
  const out = guard(dir, ['--agent', 'claude'], claudeEvent(dir, 'Bash', { command: 'rm .claude/settings.json' }));
  assert.equal(out.stdout, '');
});

test('an Edit on a file that exists cites the file\'s line', () => {
  const lines = Array.from({ length: 40 }, (_row, index) => `it('case ${index}', () => {});`);
  const dir = makeRepo({ 'src/a.test.js': `${lines.join('\n')}\n` });
  const file = path.join(dir, 'src', 'a.test.js');
  const edit = (old_string) => guard(dir, ['--agent', 'claude'],
    claudeEvent(dir, 'Edit', { file_path: file, old_string, new_string: old_string.replace("it('case", "it.only('case") }));
  assert.match(reasonOf(edit("it('case 30', () => {});")), /src\/a\.test\.js:31\./);
  // Text found more than once, or not at all: the line within the new text, as before.
  assert.match(reasonOf(edit("it('case 1")) ?? '', /src\/a\.test\.js:1\./);
  assert.match(reasonOf(edit("it('case 99', () => {});")) ?? '', /src\/a\.test\.js:1\./);
});
