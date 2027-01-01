// `scent_smell` over MCP: reads the marks, never writes, refuses what is not a repository-relative path.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { handleMessage, TOOLS } from '../../mcp/src/server.mjs';
import { backfill, scentStorePath, smell } from '../../explain/src/scent-repo.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-scent-mcp-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const emptyConfig = path.join(tmp, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, '');
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: emptyConfig,
  GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
};
const git = (cwd, args, date) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], {
  cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...GIT_ENV, ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) },
});
const write = (dir, name, text) => fs.writeFileSync(path.join(dir, name), text);
const commit = (dir, message, date) => {
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', message], date);
  return git(dir, ['rev-parse', 'HEAD']).trim();
};

// a.js is changed and reverted; c.js imports a.js and was never touched.
const dir = path.join(tmp, 'repo');
fs.mkdirSync(dir);
git(dir, ['init', '-q', '-b', 'main']);
write(dir, 'a.js', 'export const a = 0;\n');
write(dir, 'c.js', "import { a } from './a.js';\nexport const c = a;\n");
commit(dir, 'base', '2026-12-01T10:00:00Z');
write(dir, 'a.js', 'export const a = 1;\n');
const reverted = commit(dir, 'change a', '2026-12-02T10:00:00Z');
git(dir, ['revert', '--no-edit', reverted], '2026-12-03T10:00:00Z');
const revert = git(dir, ['rev-parse', 'HEAD']).trim();
backfill(dir, { since: '12.months' });

// A fixed clock: the fixture's revert has a fixed date, and against the real clock its mark would decay out.
const NOW = Date.parse('2026-12-29T00:00:00Z');
const hookFor = (root) => ({ model: { components: [], relationships: [] }, graph: null,
  scentFor: (paths, options) => smell(root, paths, { ...options, now: NOW }) });
const withHook = hookFor(dir);
const withoutHook = { model: { components: [], relationships: [] }, graph: null };
/** @param {object} args @param {any} [context] */
const call = async (args, context = withHook, id = 1) => handleMessage(
  { jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'scent_smell', arguments: args } }, context);

test('scent_smell is listed, read-only in its words, with a closed schema', () => {
  const tool = TOOLS.find((t) => t.name === 'scent_smell');
  assert.ok(tool, 'scent_smell is not advertised');
  assert.equal(tool.inputSchema.additionalProperties, false);
  assert.deepEqual(tool.inputSchema.required, ['paths']);
  assert.equal(tool.inputSchema.properties.paths.maxItems, 50);
  assert.match(tool.description, /never writes/);
  assert.match(tool.description, /fact about history, not a judgement/);
  assert.match(tool.description, /mirofy scent backfill/);
  assert.doesNotMatch(tool.description, /prevent|saves|avoid/i);
});

test('scent_smell after a backfill answers the mark line and parseable JSON', async () => {
  const response = await call({ paths: ['a.js'] });
  assert.equal(response.result.isError, false);
  const [view, json] = response.result.content;
  assert.match(view.text, new RegExp(`reverted in ${revert.slice(0, 7)} \\(reverts ${reverted.slice(0, 7)}\\)`));
  const parsed = JSON.parse(json.text);
  assert.equal(parsed.marks.length >= 1, true);
  assert.equal(parsed.marks[0].evidence.revert, revert);
});

test('scent_smell spreads to importers by default and not with spread:false', async () => {
  const on = JSON.parse((await call({ paths: ['c.js'] })).result.content[1].text);
  assert.ok(on.marks.some((m) => m.via), 'no mark reached the importer');
  const off = JSON.parse((await call({ paths: ['c.js'], spread: false })).result.content[1].text);
  assert.equal(off.marks.length, 0);
  const direct = JSON.parse((await call({ paths: ['a.js'], spread: false })).result.content[1].text);
  assert.ok(direct.marks.length >= 1 && direct.marks.every((m) => !m.via));
});

test('scent_smell refuses a .. segment, an absolute path, bad shapes and extra arguments', async () => {
  const refused = [
    { paths: ['../outside.js'] },
    { paths: ['src/../../x.js'] },
    { paths: ['..\\x.js'] },
    { paths: ['/etc/passwd'] },
    { paths: ['C:\\Windows\\x.js'] },
    { paths: [] },
    { paths: Array.from({ length: 51 }, (_, i) => `f${i}.js`) },
    { paths: [''] },
    { paths: ['x'.repeat(1025)] },
    { paths: [7] },
    { paths: 'a.js' },
    { paths: ['a.js'], spread: 'no' },
    { paths: ['a.js'], extra: true },
    { paths: ['a.js'], command: 'ls' },
    {},
  ];
  for (const args of refused) {
    const response = await call(args);
    assert.equal(response.result.isError, true, `accepted ${JSON.stringify(args).slice(0, 80)}`);
    assert.match(response.result.content[0].text, /^scent_smell: /);
  }
});

test('scent_smell never writes: the store file is unchanged by calls', async () => {
  const store = scentStorePath(dir);
  // Something for each writer to change: tidy would drop this line, backfill would add this revert.
  fs.appendFileSync(store, 'not a record\n');
  write(dir, 'a.js', 'export const a = 2;\n');
  const again = commit(dir, 'change a again', '2026-12-04T10:00:00Z');
  git(dir, ['revert', '--no-edit', again], '2026-12-05T10:00:00Z');
  const before = fs.statSync(store);
  const bytes = fs.readFileSync(store);
  await call({ paths: ['a.js', 'c.js'] });
  await call({ paths: ['a.js'], spread: false });
  await call({ paths: ['../x'] });
  const after2 = fs.statSync(store);
  assert.equal(after2.size, before.size);
  assert.equal(after2.mtimeMs, before.mtimeMs);
  assert.deepEqual(fs.readFileSync(store), bytes);
});

test('scent_smell without repository access answers unavailable', async () => {
  const response = await call({ paths: ['a.js'] }, withoutHook);
  assert.equal(response.result.isError, true);
  assert.match(response.result.content[0].text, /no access to the repository/);
});

test('scent_smell answers a fixed message, with no path, when the store cannot be read', async () => {
  const plain = fs.mkdtempSync(path.join(tmp, 'plain-'));
  const failing = { ...withHook, scentFor: () => { throw new Error(`EACCES: ${scentStorePath(dir)}`); } };
  for (const context of [hookFor(plain), failing]) {
    const response = await call({ paths: ['a.js'] }, context);
    assert.equal(response.result.isError, true);
    assert.equal(response.result.content[0].text, "scent_smell: could not read this repository's marks.");
  }
});

test('scent_smell names an unknown argument inertly', async () => {
  const response = await call({ paths: ['a.js'], ['x\u202ey']: 1 });
  assert.equal(response.result.isError, true);
  assert.doesNotMatch(response.result.content[0].text, /\u202e/);
  assert.match(response.result.content[0].text, /unknown argument\(s\) "x\\u\{202E\}y"/);
});
