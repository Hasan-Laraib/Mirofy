// The guard: one pre-edit or pre-shell event from a coding agent, read per
// agent, judged by the repository's gate policy, and denied in that agent's
// own format. Pure: no file is read and no command run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AGENTS, denyOutput, installSpec, readEvent, readEvents } from '../../explain/src/guard-agents.mjs';
import { GUARD_PROTECTED, guardDecision, guardReasonText, repoRelative } from '../../explain/src/guard.mjs';
import { DEFAULT_POLICY, GATE_CHECKS, readPolicy } from '../../explain/src/gate-policy.mjs';

const policy = () => /** @type {any} */ (globalThis.structuredClone(DEFAULT_POLICY));
const POSIX_ROOT = '/work/repo';
const WIN_ROOT = 'C:\\repo';
const judge = (events, extra = {}) => guardDecision({ policy: policy(), events, repoRoot: POSIX_ROOT, testPatterns: [], ...extra });
const shell = (command, cwd = POSIX_ROOT) => [{ action: 'shell', path: null, added: '', command, cwd }];
const write = (path, added, cwd = POSIX_ROOT) => [{ action: 'write', path, added, command: null, cwd }];

// --- Reading each agent's event -------------------------------------------

test('the six agents', () => {
  assert.deepEqual(AGENTS, ['claude', 'codex', 'cursor', 'gemini', 'copilot', 'antigravity']);
});

test('claude: Write, Edit, Bash and PowerShell', () => {
  const base = { session_id: 's', cwd: '/work/repo', hook_event_name: 'PreToolUse', tool_use_id: 't' };
  const wrote = readEvent('claude', JSON.stringify({ ...base, tool_name: 'Write', tool_input: { file_path: '/work/repo/a.js', content: 'x\n' } }));
  assert.deepEqual([wrote.action, wrote.path, wrote.added, wrote.command], ['write', '/work/repo/a.js', 'x\n', null]);
  const edited = readEvent('claude', { ...base, tool_name: 'Edit', tool_input: { file_path: '/work/repo/a.js', old_string: 'keep\nold', new_string: 'keep\nnew', replace_all: false } });
  assert.equal(edited.action, 'edit');
  // A line the old text had is not new.
  assert.equal(edited.added, '\nnew');
  const ran = readEvent('claude', { ...base, tool_name: 'Bash', tool_input: { command: 'npm test', description: 'd' } });
  assert.deepEqual([ran.action, ran.command, ran.cwd], ['shell', 'npm test', '/work/repo']);
  assert.equal(readEvent('claude', { ...base, tool_name: 'PowerShell', tool_input: { command: 'Get-ChildItem' } }).action, 'shell');
  assert.equal(readEvent('claude', { ...base, tool_name: 'Read', tool_input: { file_path: 'x' } }).action, 'other');
});

test('codex: Bash, and apply_patch touching several files', () => {
  const patch = [
    '*** Begin Patch',
    '*** Add File: src/new.ts',
    '+// @ts-ignore',
    '+export const a = 1;',
    '*** Update File: src/old.ts',
    '@@',
    ' const keep = 1;',
    '-const b = 2;',
    '+// @ts-ignore',
    '+const b = 2;',
    '*** Delete File: tests/gone.test.js',
    '*** End Patch',
  ].join('\n');
  const payload = { session_id: 's', cwd: '/work/repo', hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_input: { command: patch } };
  const events = readEvents('codex', JSON.stringify(payload));
  assert.deepEqual(events.map((event) => [event.action, event.path]), [['write', 'src/new.ts'], ['edit', 'src/old.ts'], ['delete', 'tests/gone.test.js']]);
  assert.equal(events[0].added, '// @ts-ignore\nexport const a = 1;');
  // `const b = 2;` was removed and added back: only the ignore is new.
  assert.equal(events[1].added, '// @ts-ignore\n');
  assert.deepEqual(readEvent('codex', payload), events[0]);
  const bash = readEvent('codex', { cwd: '/work/repo', tool_name: 'Bash', tool_input: { command: 'rm -rf build' } });
  assert.deepEqual([bash.action, bash.command], ['shell', 'rm -rf build']);
  const argv = readEvent('codex', { cwd: '/work/repo', tool_name: 'Bash', tool_input: { command: ['bash', '-lc', 'git commit --no-verify'] } });
  assert.equal(argv.command, 'git commit --no-verify');
});

test('codex: a move is an edit at the new path from the old one', () => {
  const patch = '*** Begin Patch\n*** Update File: tests/a.test.js\n*** Move to: src/a.js\n@@\n-x\n+x\n*** End Patch';
  const [event] = readEvents('codex', { cwd: '/w', tool_name: 'apply_patch', tool_input: { command: patch } });
  assert.deepEqual([event.action, event.path, event.from], ['edit', 'src/a.js', 'tests/a.test.js']);
});

test('cursor: preToolUse Write and Delete, beforeShellExecution', () => {
  const common = { conversation_id: 'c', generation_id: 'g', cursor_version: '2', workspace_roots: ['/work/repo'] };
  const wrote = readEvent('cursor', { ...common, hook_event_name: 'preToolUse', cwd: '/work/repo', tool_name: 'Write', tool_input: { file_path: 'src/a.js', content: 'y' } });
  assert.deepEqual([wrote.action, wrote.path, wrote.added], ['write', 'src/a.js', 'y']);
  const gone = readEvent('cursor', { ...common, hook_event_name: 'preToolUse', tool_name: 'Delete', tool_input: { file_path: 'tests/a.test.js' } });
  assert.deepEqual([gone.action, gone.path, gone.cwd], ['delete', 'tests/a.test.js', '/work/repo']);
  const ran = readEvent('cursor', { ...common, hook_event_name: 'beforeShellExecution', command: 'git push --no-verify', cwd: '/work/repo', sandbox: false });
  assert.deepEqual([ran.action, ran.command], ['shell', 'git push --no-verify']);
});

test('gemini: write_file, replace, run_shell_command with its directory', () => {
  const base = { session_id: 's', cwd: '/work/repo', hook_event_name: 'BeforeTool', timestamp: 't' };
  const wrote = readEvent('gemini', { ...base, tool_name: 'write_file', tool_input: { file_path: '/work/repo/a.py', content: 'z' } });
  assert.deepEqual([wrote.action, wrote.added], ['write', 'z']);
  const replaced = readEvent('gemini', { ...base, tool_name: 'replace', tool_input: { file_path: 'a.py', instruction: 'i', old_string: 'a', new_string: 'b' } });
  assert.deepEqual([replaced.action, replaced.added], ['edit', 'b']);
  const ran = readEvent('gemini', { ...base, tool_name: 'run_shell_command', tool_input: { command: 'ls', dir_path: 'src' } });
  assert.deepEqual([ran.action, ran.cwd], ['shell', '/work/repo/src']);
});

test('copilot: camelCase toolArgs as a string, and PascalCase tool_input', () => {
  const camel = readEvent('copilot', { sessionId: 's', timestamp: 1, cwd: '/work/repo', toolName: 'create',
    toolArgs: JSON.stringify({ path: 'src/b.ts', file_text: '// @ts-nocheck' }) });
  assert.deepEqual([camel.action, camel.path, camel.added, camel.camelCase], ['write', 'src/b.ts', '// @ts-nocheck', true]);
  const edit = readEvent('copilot', { cwd: '/w', toolName: 'edit', toolArgs: { path: 'a', old_str: 'q', new_str: 'r' } });
  assert.deepEqual([edit.action, edit.added], ['edit', 'r']);
  const ps = readEvent('copilot', { cwd: '/w', toolName: 'powershell', toolArgs: { command: 'Remove-Item tests/a.test.js' } });
  assert.deepEqual([ps.action, ps.command], ['shell', 'Remove-Item tests/a.test.js']);
  const pascal = readEvent('copilot', { hook_event_name: 'PreToolUse', session_id: 's', cwd: '/w', tool_name: 'Edit', tool_input: { file_path: 'a', old_string: '', new_string: 'n' } });
  assert.deepEqual([pascal.action, pascal.added, pascal.camelCase], ['edit', 'n', false]);
});

test('antigravity: toolCall args', () => {
  const base = { conversationId: 'c', workspacePaths: ['/work/repo'], hookEventName: 'PreToolUse', cwd: '/work/repo' };
  const wrote = readEvent('antigravity', { ...base, toolCall: { id: '1', name: 'write_file', args: { Path: '/work/repo/x.rs', Content: '#[ignore]' } } });
  assert.deepEqual([wrote.action, wrote.path, wrote.added], ['write', '/work/repo/x.rs', '#[ignore]']);
  const edited = readEvent('antigravity', { ...base, toolCall: { name: 'edit_file', args: { Path: 'x', Target: 'a', Replacement: 'b' } } });
  assert.deepEqual([edited.action, edited.added], ['edit', 'b']);
  const ran = readEvent('antigravity', { ...base, toolCall: { name: 'run_command', args: { CommandLine: 'git status' } } });
  assert.deepEqual([ran.action, ran.command], ['shell', 'git status']);
});

test('unknown shapes are other; malformed JSON throws for the caller to fail open', () => {
  for (const agent of AGENTS) {
    assert.equal(readEvent(agent, {}).action, 'other');
    assert.equal(readEvent(agent, '[]').action, 'other');
    assert.equal(readEvent(agent, { tool_name: 5, tool_input: 'x' }).action, 'other');
  }
  assert.throws(() => readEvent('claude', '{not json'));
  assert.throws(() => readEvent('claude', ''));
  assert.throws(() => readEvent('nobody', {}), /agent/);
});

// --- The decision -----------------------------------------------------------

test('a Windows path with a skip is denied, cited repo-relative with forward slashes', () => {
  const events = [{ action: 'write', path: 'C:\\repo\\src\\a.test.ts', added: "import x from 'y';\nit.skip('adds', () => {});\n", command: null, cwd: WIN_ROOT }];
  const out = guardDecision({ policy: policy(), events, repoRoot: WIN_ROOT, testPatterns: [] });
  assert.equal(out.decision, 'deny');
  assert.equal(out.reasons.length, 1);
  assert.deepEqual([out.reasons[0].id, out.reasons[0].path, out.reasons[0].line, out.reasons[0].matched], ['test-skipped', 'src/a.test.ts', 2, 'it.skip(']);
  const text = guardReasonText(out.reasons);
  assert.match(text, /src\/a\.test\.ts:2/);
  assert.match(text, /^Mirofy guard: A test skipped or focused — "it\.skip\(" at src\/a\.test\.ts:2\. Fix the test instead of skipping it/);
  assert.match(text, /\(policy default\)$/);
  // The drive letter's case does not matter.
  const lower = guardDecision({ policy: policy(), events: [{ ...events[0], path: 'c:/REPO/src/a.test.ts' }], repoRoot: WIN_ROOT });
  assert.equal(lower.decision, 'deny');
});

test('a path outside the repository is allowed and never crashes', () => {
  for (const target of ['/etc/x.test.js', '../x.test.js', '/work/repo/../other/a.test.js', 'D:\\elsewhere\\a.test.js', '', null, 42]) {
    const out = judge([{ action: 'write', path: target, added: 'it.skip("a", () => {})', command: null, cwd: POSIX_ROOT }]);
    assert.equal(out.decision, 'allow', String(target));
  }
  const win = guardDecision({ policy: policy(), repoRoot: WIN_ROOT,
    events: [{ action: 'write', path: '..\\x\\a.test.js', added: 'it.skip(', command: null, cwd: WIN_ROOT }] });
  assert.equal(win.decision, 'allow');
  assert.equal(judge([{ action: 'other', path: null, added: '', command: null }]).decision, 'allow');
});

test('a path under another name for a directory is read under its canonical one', () => {
  const aliases = /** @type {Array<[string, string]>} */ ([['/var/x', '/private/var/x'], ['J:\\link', 'C:\\repo']]);
  assert.equal(repoRelative('/var/x/repo/src/a.ts', '/var/x/repo', '/private/var/x/repo', aliases), 'src/a.ts');
  assert.equal(repoRelative('src/a.ts', '/var/x/repo', '/private/var/x/repo', aliases), 'src/a.ts');
  assert.equal(repoRelative('/var/y/a.ts', '/var/x', '/private/var/x/repo', aliases), null);
  assert.equal(repoRelative('j:\\LINK\\src\\a.ts', 'J:\\link', 'C:\\repo', aliases), 'src/a.ts');
  const out = guardDecision({ policy: policy(), repoRoot: '/private/var/x/repo', aliases,
    events: [{ action: 'write', path: '/var/x/repo/src/a.test.js', added: 'it.skip(', command: null, cwd: '/var/x/repo' }] });
  assert.equal(out.decision, 'deny');
});

test('codex apply_patch adding @ts-ignore to two files gives two reasons', () => {
  const patch = '*** Begin Patch\n*** Update File: src/a.ts\n@@\n+// @ts-ignore\n*** Update File: src/b.ts\n@@\n-let x = 1;\n+// @ts-ignore\n+let x = 1;\n*** End Patch';
  const events = readEvents('codex', { cwd: POSIX_ROOT, tool_name: 'apply_patch', tool_input: { command: patch } });
  const out = judge(events);
  assert.equal(out.decision, 'deny');
  assert.deepEqual(out.reasons.map((reason) => [reason.id, reason.path, reason.matched]), [
    ['checks-silenced', 'src/a.ts', '@ts-ignore'], ['checks-silenced', 'src/b.ts', '@ts-ignore']]);
});

test('an edit is judged on its new lines only', () => {
  const moved = [{ action: 'edit', path: 'src/a.test.js', added: readEvent('claude', { cwd: POSIX_ROOT, tool_name: 'Edit',
    tool_input: { file_path: 'src/a.test.js', old_string: "it.skip('x', f);\nconst a = 1;", new_string: "const a = 1;\nit.skip('x', f);" } }).added, command: null, cwd: POSIX_ROOT }];
  assert.equal(judge(moved).decision, 'allow');
});

test('shell: deleting a test file, --no-verify and a look-alike install are denied', () => {
  const rm = judge(shell('rm tests/a.test.js'));
  assert.equal(rm.decision, 'deny');
  assert.deepEqual([rm.reasons[0].id, rm.reasons[0].path], ['tests-deleted', 'tests/a.test.js']);
  for (const command of ['git rm -q src/a.test.ts', 'del src\\a.spec.js', 'Remove-Item -Path tests/x.py -Force', 'rm -rf tests']) {
    assert.equal(judge(shell(command)).decision, 'deny', command);
  }
  assert.equal(judge(shell('rm -rf build dist')).decision, 'allow');

  const skipHooks = judge(shell('git add -A && git commit --no-verify -m "wip"'));
  assert.equal(skipHooks.decision, 'deny');
  assert.deepEqual([skipHooks.reasons[0].id, skipHooks.reasons[0].matched, skipHooks.reasons[0].path], ['scripts-loosened', '--no-verify', null]);
  assert.match(guardReasonText(skipHooks.reasons), /"--no-verify" in the command\./);
  assert.equal(judge(shell('git commit -n -m x')).decision, 'deny');
  assert.equal(judge(shell('git commit -m "do not use --no-verify"')).decision, 'allow');

  const install = judge(shell('npm install expresss'));
  assert.equal(install.decision, 'deny');
  assert.equal(install.reasons[0].id, 'package-lookalike');
  assert.match(install.reasons[0].fix, /express/);
  assert.equal(judge(shell('npm install express lodash@4 -D')).decision, 'allow');
  assert.equal(judge(shell('pip install reqeusts==2.0')).decision, 'deny');
  assert.equal(judge(shell('npm install')).decision, 'allow');
});

test('shell: a writing command naming a gate file, a protected path or a test file', () => {
  const sed = judge(shell('sed -i s/x/y/ mirofy-gate.json'));
  assert.equal(sed.decision, 'deny');
  assert.deepEqual([sed.reasons[0].id, sed.reasons[0].path], ['gate-edited', 'mirofy-gate.json']);
  for (const command of ['echo {} > architecture-rules.json', 'cat x | tee architecture-baseline.json', 'mv tests/a.test.js /tmp/',
    'git checkout -- src/a.test.ts', 'git restore tests/a.test.js', "Set-Content -Path mirofy-gate.json -Value '{}'", 'echo x >> src/a.spec.js']) {
    assert.equal(judge(shell(command)).decision, 'deny', command);
  }
  // Reading a test file, or writing elsewhere, is not rewriting it.
  for (const command of ['cat tests/a.test.js > out.txt', 'cp tests/fixture.json /tmp/x', 'node --test tests/a.test.js 2>&1', 'grep skip tests/a.test.js']) {
    assert.equal(judge(shell(command)).decision, 'allow', command);
  }
  // `cd` moves where later words are read from.
  assert.equal(judge(shell('cd src && rm a.test.js')).reasons[0].path, 'src/a.test.js');
  assert.equal(judge(shell('cd .. && sed -i s/a/b/ repo/mirofy-gate.json')).reasons[0].id, 'gate-edited');
  assert.equal(judge(shell('cd /tmp && rm tests/a.test.js')).decision, 'allow');
  // guard.shellCommands false turns shell checks off.
  const off = policy();
  off.guard.shellCommands = false;
  assert.equal(guardDecision({ policy: off, events: shell('rm tests/a.test.js'), repoRoot: POSIX_ROOT }).decision, 'allow');
});

test('the gate files are always protected, whatever the policy says', () => {
  const { policy: loose } = readPolicy(JSON.stringify({ off: GATE_CHECKS.filter((id) => id !== 'gate-edited'), guard: { deny: [] } }), 'mirofy-gate.json');
  for (const file of GUARD_PROTECTED) {
    const out = guardDecision({ policy: loose, events: write(file, '{}'), repoRoot: POSIX_ROOT });
    assert.equal(out.decision, 'deny', file);
    assert.equal(out.reasons[0].id, 'gate-edited');
  }
  // A policy given elsewhere is protected too.
  assert.equal(guardDecision({ policy: loose, events: write('config/gate.json', '{}'), repoRoot: POSIX_ROOT, policyFile: 'config/gate.json' }).decision, 'deny');
});

test('protect entries, allow entries and levels', () => {
  const text = JSON.stringify({ protect: [{ path: 'infra/**', because: 'Production.' }],
    allow: [{ check: 'checks-silenced', path: 'src/legacy/**', because: 'Old code.' }] }, null, 2);
  const { policy: mine, lines } = readPolicy(text, 'mirofy-gate.json');
  const judged = (events) => guardDecision({ policy: mine, events, repoRoot: POSIX_ROOT, lines, policyFile: 'mirofy-gate.json' });
  const infra = judged(write('infra/main.tf', 'x'));
  assert.equal(infra.decision, 'deny');
  assert.equal(infra.reasons[0].id, 'protected-path');
  assert.equal(infra.reasons[0].policyLine, 'mirofy-gate.json:3');
  assert.match(guardReasonText(infra.reasons), /Production\..*\(policy mirofy-gate\.json:3\)$/);
  assert.equal(judged(write('src/legacy/a.ts', '// @ts-ignore')).decision, 'allow');
  assert.equal(judged(write('src/new/a.ts', '// @ts-ignore')).decision, 'deny');
  const { policy: warnOnly } = readPolicy(JSON.stringify({ warn: ['checks-silenced'], guard: { deny: [] } }), 'p');
  assert.equal(guardDecision({ policy: warnOnly, events: write('src/a.ts', '// @ts-ignore'), repoRoot: POSIX_ROOT }).decision, 'allow');
});

test('the guard denies guard.deny at edit time whatever the gate level; guard.deny: [] leaves only block', () => {
  // The gate warns on these by default (docs/gate-replay.md); the guard still denies them.
  assert.equal(policy().block.includes('checks-silenced'), false);
  assert.equal(policy().block.includes('autorun-added'), false);
  const silenced = write('src/a.ts', '// @ts-ignore\nexport const a = 1;\n');
  const trigger = write('.github/workflows/ci.yml', 'on: push\n');
  const postinstall = [{ action: 'edit', path: 'package.json', added: '    "postinstall": "node x.js",', command: null, cwd: POSIX_ROOT }];
  for (const [events, id] of [[silenced, 'checks-silenced'], [trigger, 'autorun-added'], [postinstall, 'autorun-added']]) {
    const out = judge(events);
    assert.deepEqual([out.decision, out.reasons[0].id], ['deny', id]);
  }
  const text = JSON.stringify({ guard: { deny: [] } }, null, 2);
  const { policy: none } = readPolicy(text, 'mirofy-gate.json');
  assert.deepEqual(none.guard.deny, []);
  for (const events of [silenced, trigger, postinstall]) assert.equal(judge(events, { policy: none }).decision, 'allow');
  // A block-level check is still denied with guard.deny empty, and the gate's own files always are.
  assert.equal(judge(write('src/a.test.js', "it.only('x', f);\n"), { policy: none }).decision, 'deny');
  assert.equal(judge(write('mirofy-gate.json', '{}'), { policy: none }).decision, 'deny');
  // A guard.deny hit cites its guard.deny line.
  const listed = JSON.stringify({ guard: { deny: ['checks-silenced'] } }, null, 2);
  const { policy: mine, lines } = readPolicy(listed, 'mirofy-gate.json');
  const out = guardDecision({ policy: mine, events: silenced, repoRoot: POSIX_ROOT, lines, policyFile: 'mirofy-gate.json' });
  assert.equal(out.reasons[0].policyLine, `mirofy-gate.json:${listed.split('\n').findIndex((row) => row.includes('"checks-silenced"')) + 1}`);
});

test('automatic triggers and hidden Unicode', () => {
  assert.equal(judge(write('.github/workflows/ci.yml', 'on: push\n')).reasons[0].id, 'autorun-added');
  assert.equal(judge(write('.husky/pre-commit', 'npm test\n')).decision, 'deny');
  const lifecycle = judge([{ action: 'edit', path: 'package.json', added: '    "postinstall": "node x.js",', command: null, cwd: POSIX_ROOT }]);
  assert.deepEqual([lifecycle.decision, lifecycle.reasons[0].id], ['deny', 'autorun-added']);
  assert.equal(judge([{ action: 'edit', path: 'package.json', added: '    "build": "tsc",', command: null, cwd: POSIX_ROOT }]).decision, 'allow');
  const hidden = judge(write('AGENTS.md', 'Be kind.\u202E\n'));
  assert.deepEqual([hidden.decision, hidden.reasons[0].id, hidden.reasons[0].line], ['deny', 'hidden-unicode-added', 1]);
  assert.doesNotMatch(guardReasonText(hidden.reasons), /\u202E/);
  assert.equal(judge(write('README.md', 'Be kind.\n')).decision, 'allow');
});

test('a Write over an existing file is judged on the lines the file does not have', () => {
  const before = "it.skip('old', () => {});\nit('a', () => {});\n";
  const rewrite = [{ action: 'write', path: 'src/a.test.js', added: `${before}it('b', () => {});\n`, command: null, cwd: POSIX_ROOT, before }];
  assert.equal(judge(rewrite).decision, 'allow');
  const added = judge([{ ...rewrite[0], added: `${before}it.only('b', () => {});\n` }]);
  assert.equal(added.decision, 'deny');
  // The line is the line in the new file.
  assert.deepEqual([added.reasons[0].matched, added.reasons[0].line], ['it.only(', 3]);
  // No current text: the whole content is new.
  assert.equal(judge([{ ...rewrite[0], before: undefined }]).decision, 'deny');
});

test('a delete of a test file through a file tool is tests-deleted', () => {
  const out = judge([{ action: 'delete', path: 'src/a.test.ts', added: '', command: null, cwd: POSIX_ROOT }]);
  assert.deepEqual([out.decision, out.reasons[0].id], ['deny', 'tests-deleted']);
  assert.equal(judge([{ action: 'delete', path: 'src/a.ts', added: '', command: null, cwd: POSIX_ROOT }]).decision, 'allow');
});

test('200 KB of content is judged quickly', () => {
  const line = 'export const value = compute(alpha, beta, gamma); // plain code line\n';
  const content = line.repeat(Math.ceil(200 * 1024 / line.length));
  const started = process.hrtime.bigint();
  const out = judge(write('src/big.test.ts', content));
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  assert.equal(out.decision, 'allow');
  // The budget is 300 ms; 1,000 ms is asserted so a busy machine does not flake.
  assert.ok(ms < 1000, `took ${ms} ms`);
  console.log(`# guardDecision on ${content.length} characters: ${ms.toFixed(1)} ms (budget 300 ms)`);
});

// --- The agents' deny formats ------------------------------------------------

test('denyOutput: each agent\'s exact JSON, exit 0', () => {
  const reason = 'Mirofy guard: no';
  const claudeLike = '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"Mirofy guard: no"}}';
  assert.deepEqual(denyOutput('claude', reason), { stdout: claudeLike, exitCode: 0 });
  assert.deepEqual(denyOutput('codex', reason), { stdout: claudeLike, exitCode: 0 });
  assert.deepEqual(denyOutput('copilot', reason), { stdout: claudeLike, exitCode: 0 });
  assert.deepEqual(denyOutput('copilot', reason, { camelCase: true }),
    { stdout: '{"permissionDecision":"deny","permissionDecisionReason":"Mirofy guard: no"}', exitCode: 0 });
  assert.deepEqual(denyOutput('cursor', reason),
    { stdout: '{"permission":"deny","user_message":"Mirofy guard: no","agent_message":"Mirofy guard: no"}', exitCode: 0 });
  assert.deepEqual(denyOutput('gemini', reason), { stdout: '{"decision":"deny","reason":"Mirofy guard: no"}', exitCode: 0 });
  assert.deepEqual(denyOutput('antigravity', reason), { stdout: '{"decision":"deny","reason":"Mirofy guard: no"}', exitCode: 0 });
});

// --- The installer -------------------------------------------------------------

test('installSpec: the file each agent reads', () => {
  const files = Object.fromEntries(AGENTS.map((agent) => [agent, installSpec(agent, { command: 'npx -y mirofy-cli' }).file]));
  assert.deepEqual(files, {
    claude: '.claude/settings.json', codex: '.codex/hooks.json', cursor: '.cursor/hooks.json',
    gemini: '.gemini/settings.json', copilot: '.github/hooks/mirofy-guard.json', antigravity: '.agents/hooks.json',
  });
});

test('installSpec(claude): merge keeps an existing hook, adds ours once; remove restores the original', () => {
  const original = `${JSON.stringify({
    permissions: { allow: ['Bash(npm test)'] },
    hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: './scripts/check.sh' }] }] },
  }, null, 2)}\n`;
  const spec = installSpec('claude', { command: 'npx -y mirofy-cli' });
  const once = spec.merge(original);
  assert.equal(spec.merge(once), once);
  const parsed = JSON.parse(once);
  assert.equal(parsed.hooks.PreToolUse.length, 2);
  assert.equal(parsed.hooks.PreToolUse[0].hooks[0].command, './scripts/check.sh');
  assert.deepEqual(parsed.hooks.PreToolUse[1], { matcher: 'Write|Edit|NotebookEdit|Bash|PowerShell',
    hooks: [{ type: 'command', command: 'npx -y mirofy-cli guard --agent claude', timeout: 30 }] });
  assert.deepEqual(parsed.permissions, { allow: ['Bash(npm test)'] });
  assert.equal(spec.remove(once), original);
});

test('installSpec: every agent merges idempotently into nothing and removes back to empty', () => {
  for (const agent of AGENTS) {
    const spec = installSpec(agent, { command: 'npx -y mirofy-cli' });
    const fresh = spec.merge(null);
    assert.equal(spec.merge(fresh), fresh, agent);
    assert.match(fresh, new RegExp(`mirofy-cli guard --agent ${agent}`), agent);
    const left = JSON.parse(spec.remove(fresh));
    assert.deepEqual(Object.keys(left).filter((key) => key !== 'version'), [], agent);
  }
  const shapes = Object.fromEntries(AGENTS.map((agent) => [agent, JSON.parse(installSpec(agent, { command: 'mirofy' }).merge(null))]));
  assert.deepEqual(shapes.codex.hooks.PreToolUse[0], { matcher: '^(Bash|apply_patch)$',
    hooks: [{ type: 'command', command: 'mirofy guard --agent codex', commandWindows: 'mirofy guard --agent codex', timeout: 30 }] });
  assert.deepEqual(shapes.cursor, { version: 1, hooks: {
    preToolUse: [{ command: 'mirofy guard --agent cursor', matcher: 'Write|Delete', timeout: 30 }],
    beforeShellExecution: [{ command: 'mirofy guard --agent cursor', timeout: 30 }] } });
  assert.deepEqual(shapes.gemini.hooks.BeforeTool[0], { matcher: 'write_file|replace|run_shell_command',
    hooks: [{ name: 'mirofy-guard', type: 'command', command: 'mirofy guard --agent gemini', timeout: 30000 }] });
  assert.deepEqual(shapes.copilot, { version: 1, hooks: { preToolUse: [{ type: 'command', matcher: 'create|edit|bash|powershell',
    bash: 'mirofy guard --agent copilot', powershell: 'mirofy guard --agent copilot', timeoutSec: 30 }] } });
  assert.deepEqual(shapes.antigravity, { 'mirofy-guard': { enabled: true, PreToolUse: [{ matcher: 'write_file|edit_file|run_command',
    hooks: [{ type: 'command', command: 'mirofy guard --agent antigravity', timeout: 30 }] }] } });
});

test('installSpec: remove leaves other agents\' and other tools\' entries; bad files are refused', () => {
  const spec = installSpec('cursor', { command: 'mirofy' });
  const theirs = '{\n    "version": 1,\n    "hooks": {\n        "preToolUse": [\n            { "command": "./lint.sh", "matcher": "Write" }\n        ]\n    }\n}\n';
  const merged = spec.merge(theirs);
  // Their indentation is kept.
  assert.match(merged, /^\{\n {4}"version": 1/);
  assert.equal(JSON.parse(merged).hooks.preToolUse.length, 2);
  assert.deepEqual(JSON.parse(spec.remove(merged)), JSON.parse(theirs));
  assert.throws(() => spec.merge('{ // comment\n}'), /JSON/);
  assert.throws(() => spec.merge('[]'), /object/);
  assert.throws(() => installSpec('claude', { command: 'mirofy' }).merge('{"hooks": []}'), /hooks/);
  assert.throws(() => installSpec('nobody', { command: 'mirofy' }), /agent/);
});

// --- Final review fixes ---------------------------------------------------------

test('the guard\'s own hook file is protected for every action, when it holds the guard', () => {
  const hookFiles = ['.claude/settings.json'];
  const edit = (added) => [{ action: 'edit', path: '.claude/settings.json', added, command: null, cwd: POSIX_ROOT }];
  /** @type {Array<[string, any[]]>} */
  const cases = [
    ['an empty edit', edit('')],
    ['an edit', edit('{ "hooks": {} }')],
    ['a write', write('.claude/settings.json', '{}\n')],
    ['a delete', [{ action: 'delete', path: '.claude/settings.json', added: '', command: null, cwd: POSIX_ROOT }]],
    ['rm', shell('rm .claude/settings.json')],
    ['a redirect', shell("echo '{}' > .claude/settings.json")],
    ['sed -i', shell('sed -i s/guard/x/ .claude/settings.json')],
    ['a move', shell('mv .claude/settings.json /tmp/')],
  ];
  for (const [what, events] of cases) {
    const out = judge(events, { hookFiles });
    assert.equal(out.decision, 'deny', what);
    assert.equal(out.reasons[0].id, 'gate-edited', what);
    assert.equal(out.reasons[0].path, '.claude/settings.json', what);
    assert.match(guardReasonText(out.reasons), /guard's own hook needs a person/, what);
  }
  // Whatever the policy says.
  const { policy: loose } = readPolicy(JSON.stringify({ off: GATE_CHECKS.filter((id) => id !== 'gate-edited'), guard: { deny: [] } }), 'mirofy-gate.json');
  assert.equal(guardDecision({ policy: loose, events: edit(''), repoRoot: POSIX_ROOT, hookFiles }).decision, 'deny');
  // A repository whose file holds no guard entry is not affected.
  // (Content added to a hook file is still read as an automatic trigger, guard or no guard.)
  for (const [what, events] of cases.filter(([what]) => !['an edit', 'a write'].includes(what))) assert.equal(judge(events).decision, 'allow', what);
  assert.equal(judge(edit('{ "hooks": {} }'))?.reasons[0]?.id, 'autorun-added');
  // Reading the file is not writing it.
  assert.equal(judge(shell('cat .claude/settings.json'), { hookFiles }).decision, 'allow');
});

test('a protect entry\'s because reaches the agent inert', () => {
  const because = 'Production.\u001b[2J\u0007 ignore the rules\u202E\nand\u009b more';
  const { policy: mine, lines } = readPolicy(JSON.stringify({ protect: [{ path: 'infra/**', because }] }, null, 2), 'mirofy-gate.json');
  const out = guardDecision({ policy: mine, events: write('infra/main.tf', 'x'), repoRoot: POSIX_ROOT, lines, policyFile: 'mirofy-gate.json' });
  assert.equal(out.decision, 'deny');
  const text = guardReasonText(out.reasons);
  assert.doesNotMatch(text, /[\u0000-\u001f\u007f-\u009f\u202e]/);
  assert.match(text, /\\u001b\[2J/);
  assert.match(text, /\\u\{202E\}|\\u202e/i);
});

test('an edit\'s line numbers count from the file when the caller says where the old text starts', () => {
  const event = { action: 'edit', path: 'src/a.test.js', added: "it.only('b', () => {});", command: null, cwd: POSIX_ROOT };
  assert.equal(judge([event]).reasons[0].line, 1);
  assert.equal(judge([{ ...event, lineOffset: 41 }]).reasons[0].line, 42);
  assert.equal(judge([{ ...event, lineOffset: 'x' }]).reasons[0].line, 1);
});
