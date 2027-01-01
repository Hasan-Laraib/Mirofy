import { test } from 'node:test';
import assert from 'node:assert/strict';

import { POPULAR } from '../../explain/src/popular-packages.mjs';
import { lookalike, newDependencies, notLocked, packageChecks, registryCheck } from '../../explain/src/packages-check.mjs';

const HEAD = 'a'.repeat(40);
const NOW = Date.parse('2027-01-01T00:00:00Z');
const daysAgo = (n) => new Date(NOW - n * 86_400_000).toISOString();
/** @returns {any} */
const dep = (name, over = {}) => ({ ecosystem: 'npm', name, path: 'package.json', line: 3, field: 'dependencies', cite: `package.json:3@${HEAD}`, ...over });
const byId = (checks) => Object.fromEntries(checks.map((check) => [check.id, check]));
/** @returns {any} */
const json = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });

test('the popular lists hold well-known names in both ecosystems', () => {
  assert.ok(POPULAR.npm.size > 900 && POPULAR.pypi.size > 900);
  for (const name of ['express', 'react', '@types/node']) assert.ok(POPULAR.npm.has(name), name);
  for (const name of ['requests', 'django', 'python-dateutil', 'typing-extensions', 'typing_extensions']) assert.ok(POPULAR.pypi.has(name), name);
});

test('look-alike names', () => {
  assert.deepEqual(lookalike('expresss', 'npm', []), { target: 'express', reason: 'edit-distance' });
  assert.equal(lookalike('express', 'npm', []), null);
  assert.deepEqual(lookalike('exrpess', 'npm', []), { target: 'express', reason: 'edit-distance' });
  assert.deepEqual(lookalike('Python_Dateutil', 'pypi', []), { target: 'python-dateutil', reason: 'normalised' });
  assert.deepEqual(lookalike('lodash-debounce', 'npm', []), { target: 'lodash.debounce', reason: 'normalised' });
  assert.deepEqual(lookalike('@evil/react', 'npm', []), { target: 'react', reason: 'scope' });
  assert.deepEqual(lookalike('acme-billling', 'npm', ['acme-billing']), { target: 'acme-billing', reason: 'declared' });
});

test('names that are not look-alikes', () => {
  // A registry treats these spellings as the same project.
  for (const name of ['Django', 'PyYAML', 'typing-extensions', 'typing_extensions']) assert.equal(lookalike(name, 'pypi', []), null, name);
  // Only the owner of a scope can publish in it.
  assert.equal(lookalike('@types/nodf', 'npm', []), null);
  assert.equal(lookalike('@babel/cora', 'npm', []), null);
  assert.equal(lookalike('@types/react', 'npm', []), null);
  // Too short for distance to mean anything.
  assert.equal(lookalike('zzq', 'npm', ['zzz']), null);
  // Already declared by the repository.
  assert.equal(lookalike('expresss', 'npm', ['expresss']), null);
  assert.equal(lookalike('some-internal-billing-service', 'npm', []), null);
});

test('new npm dependencies: local specs dropped, aliases resolved, git specs kept off the registry', () => {
  const after = JSON.stringify({ dependencies: {
    old: '1', 'left-pad': '^1', shared: 'workspace:*', near: 'file:../near', mine: 'npm:@scope/real@^2', forked: 'github:me/forked',
  } }, null, 2);
  const out = newDependencies({
    changes: [{ status: 'modified', path: 'package.json' }],
    manifests: [{ path: 'package.json', before: '{"dependencies":{"old":"1"}}', after }],
    headSha: HEAD,
  });
  assert.deepEqual(out.deps.map((d) => [d.name, d.registry !== false]), [['left-pad', true], ['@scope/real', true], ['forked', false]]);
  assert.equal(out.deps.find((d) => d.name === 'left-pad').cite, `package.json:4@${HEAD}`);
  assert.deepEqual(out.declared, { npm: ['old'], pypi: [] });
  assert.deepEqual(out.notRead, []);
  assert.deepEqual(out.gaps, []);
});

test('new PyPI dependencies from requirements and pyproject', () => {
  const requirements = [
    '# pins', '-r base.txt', '-e .', 'https://example.com/x.tar.gz', 'pkg @ https://example.com/pkg.whl', './local',
    "requests[socks]>=2 ; python_version>'3'", 'Flask == 3.0  # web', 'six~=1.0', 'attrs\r', '    --hash=sha256:abc', '',
  ].join('\n');
  const pyproject = [
    '[project]', 'name = "app"', 'dependencies = [', '  "httpx[http2]>=0.27",  # client ]', "  'rich ; extra == \"x\"',", ']',
    '[tool.poetry.dependencies]', 'python = "^3.11"', 'click = "^8"', 'local = { path = "../local" }', '[tool.poetry.dependencies.pendulum]', 'version = "^3"',
    '[tool.other]', 'nope = "1"',
  ].join('\n');
  const out = newDependencies({
    changes: [
      { status: 'added', path: 'requirements-dev.txt' }, { status: 'modified', path: 'svc/pyproject.toml' }, { status: 'modified', path: 'go.mod' },
    ],
    manifests: [
      { path: 'requirements-dev.txt', before: null, after: requirements },
      { path: 'svc/pyproject.toml', before: '[project]\ndependencies = ["HTTPX"]\n', after: pyproject },
    ],
    headSha: HEAD,
  });
  assert.deepEqual(out.deps.map((d) => [d.path, d.line, d.name]), [
    ['requirements-dev.txt', 7, 'requests'], ['requirements-dev.txt', 8, 'Flask'], ['requirements-dev.txt', 9, 'six'], ['requirements-dev.txt', 10, 'attrs'],
    ['svc/pyproject.toml', 5, 'rich'], ['svc/pyproject.toml', 9, 'click'], ['svc/pyproject.toml', 11, 'pendulum'],
  ]);
  assert.ok(out.deps.every((d) => d.ecosystem === 'pypi'));
  assert.deepEqual(out.declared.pypi, ['HTTPX']);
  assert.deepEqual(out.notRead, ['go.mod']);
});

test('a single-line dependencies array is read', () => {
  const out = newDependencies({
    changes: [{ status: 'added', path: 'pyproject.toml' }],
    manifests: [{ path: 'pyproject.toml', before: null, after: '[project]\ndependencies = ["a-one[x]>=1", "b-two"]\n' }],
    headSha: HEAD,
  });
  assert.deepEqual(out.deps.map((d) => d.name), ['a-one', 'b-two']);
});

test('a manifest that cannot be read at head is a gap and leaves the checks unchecked', () => {
  const out = newDependencies({
    changes: [{ status: 'modified', path: 'package.json' }],
    manifests: [{ path: 'package.json', before: '{}', after: '{ nope' }],
    headSha: HEAD,
  });
  assert.equal(out.gaps[0].side, 'head');
  const checks = byId(packageChecks({ deps: out.deps, declared: out.declared, gaps: out.gaps, lockTexts: new Map(), registry: null, now: NOW }));
  assert.equal(checks['package-lookalike'].checked, false);
  assert.match(checks['package-lookalike'].reason, /package\.json/);
  assert.equal(checks['package-not-locked'].checked, false);
});

test('not locked', () => {
  const lock = (file, text) => new Map([[file, text]]);
  const leftPad = dep('left-pad');
  assert.equal(notLocked({ dep: leftPad, lockTexts: lock('package-lock.json', '{"packages":{}}') }), true);
  assert.equal(notLocked({ dep: leftPad, lockTexts: lock('package-lock.json', '{"dependencies":{"left-pad":"^1"}}') }), false);
  assert.equal(notLocked({ dep: leftPad, lockTexts: lock('yarn.lock', 'left-pad@^1.0.0:\n') }), false);
  assert.equal(notLocked({ dep: leftPad, lockTexts: lock('pnpm-lock.yaml', "  /left-pad/1.3.0:\n") }), false);
  // Another package whose name ends or starts the same does not count.
  assert.equal(notLocked({ dep: dep('pad'), lockTexts: lock('yarn.lock', 'left-pad@^1:\n@scope/pad@^1:\n') }), true);
  assert.equal(notLocked({ dep: leftPad, lockTexts: new Map() }), false);
  const nested = dep('left-pad', { path: 'apps/web/package.json' });
  assert.equal(notLocked({ dep: nested, lockTexts: lock('package-lock.json', '{}') }), true);
  assert.equal(notLocked({ dep: nested, lockTexts: lock('apps/other/package-lock.json', '{}') }), false);
  const py = dep('Typing_Extensions', { ecosystem: 'pypi', path: 'pyproject.toml' });
  assert.equal(notLocked({ dep: py, lockTexts: lock('uv.lock', 'name = "typing-extensions"\n') }), false);
  assert.equal(notLocked({ dep: py, lockTexts: lock('poetry.lock', 'name = "six"\n') }), true);
  assert.equal(notLocked({ dep: py, lockTexts: lock('package-lock.json', '{}') }), false);
  // A requirements file is not what poetry.lock or uv.lock locks.
  assert.equal(notLocked({ dep: dep('six', { ecosystem: 'pypi', path: 'requirements.txt' }), lockTexts: lock('uv.lock', '') }), false);
});

test('registry: found, not found, brand new, and errors', async () => {
  const seen = [];
  const fetch = async (url) => {
    seen.push(url);
    if (url.endsWith('/nope')) return json(404, {});
    if (url.endsWith('/fresh')) return json(200, { time: { created: daysAgo(3) } });
    if (url.endsWith('/boom')) throw new Error('network down');
    if (url.includes('pypi.org')) return json(200, { releases: { 2: [{ upload_time_iso_8601: daysAgo(10) }], 1: [{ upload_time_iso_8601: daysAgo(900) }] } });
    if (url.endsWith('/odd')) return json(500, {});
    return json(200, { time: { created: daysAgo(900) } });
  };
  const deps = [dep('nope'), dep('fresh'), dep('boom'), dep('@a/b'), dep('fresh'), dep('skipped', { registry: false }), dep('six', { ecosystem: 'pypi' }), dep('odd'), dep('..')];
  const results = await registryCheck(deps, { fetch, now: NOW });
  const status = Object.fromEntries(results.map((r) => [r.name, [r.status, r.created]]));
  assert.deepEqual(status, {
    nope: ['not-found', null], fresh: ['found', daysAgo(3)], boom: ['error', null], '@a/b': ['found', daysAgo(900)],
    six: ['found', daysAgo(900)], odd: ['error', null], '..': ['error', null],
  });
  assert.equal(results.length, 7);
  assert.ok(seen.includes('https://registry.npmjs.org/@a%2Fb'));
  assert.ok(seen.includes('https://pypi.org/pypi/six/json'));
  assert.ok(!seen.some((url) => url.includes('skipped') || url.includes('..')));
  assert.equal(results[0].fetchedAt, daysAgo(0));

  const checks = byId(packageChecks({ deps, declared: { npm: [], pypi: [] }, lockTexts: new Map(), registry: results, now: NOW }));
  assert.deepEqual(checks['package-not-found'].items.map((i) => [i.name, i.cite]), [['nope', `package.json:3@${HEAD}`]]);
  assert.equal(checks['package-not-found'].checked, false);
  assert.match(checks['package-not-found'].reason, /boom.*network down/);
  assert.deepEqual(checks['package-brand-new'].items.map((i) => i.name), ['fresh', 'fresh']);
  assert.equal(checks['package-brand-new'].checked, false);
});

test('a thrown fetch alone leaves package-not-found unchecked', async () => {
  const deps = [dep('boom')];
  const results = await registryCheck(deps, { fetch: async () => { throw new Error('offline'); }, now: NOW });
  const check = byId(packageChecks({ deps, registry: results, lockTexts: new Map(), now: NOW }))['package-not-found'];
  assert.deepEqual([check.checked, check.applicable, check.items.length], [false, true, 0]);
});

test('registry: four in flight at most, and a cap on names', async () => {
  let active = 0;
  let most = 0;
  const fetch = async () => {
    most = Math.max(most, ++active);
    await new Promise((resolve) => globalThis.setImmediate(resolve));
    active--;
    return json(200, { time: { created: daysAgo(900) } });
  };
  const deps = Array.from({ length: 12 }, (_, i) => dep(`pkg-${i}`));
  const results = await registryCheck(deps, { fetch, now: NOW, max: 10 });
  assert.equal(most, 4);
  assert.deepEqual(results.slice(10).map((r) => [r.status, r.reason]), [['error', 'over the 10-name limit'], ['error', 'over the 10-name limit']]);
});

test('registry: a request that never answers times out', async () => {
  const fetch = (url, { signal }) => new Promise((resolve, reject) => {
    const alive = setTimeout(() => resolve(json(404, {})), 5000);
    signal.addEventListener('abort', () => { clearTimeout(alive); reject(signal.reason); });
  });
  const [result] = await registryCheck([dep('slow')], { fetch, timeoutMs: 20, now: NOW });
  assert.equal(result.status, 'error');
});

test('package checks offline', () => {
  const checks = packageChecks({ deps: [dep('expresss')], declared: { npm: [], pypi: [] }, lockTexts: new Map(), registry: null, now: NOW });
  assert.deepEqual(checks.map((c) => c.id), ['package-lookalike', 'package-not-locked', 'package-not-found', 'package-brand-new']);
  const by = byId(checks);
  assert.deepEqual(by['package-lookalike'].items[0], { ...dep('expresss'), target: 'express', match: 'edit-distance' });
  assert.deepEqual([by['package-not-locked'].applicable, by['package-not-locked'].reason], [false, 'no lockfile']);
  for (const id of ['package-not-found', 'package-brand-new']) {
    assert.deepEqual([by[id].checked, by[id].applicable, by[id].reason], [true, false, 'not run (offline); pass --registry to read the registries']);
  }
});

test('not-locked items, an unreadable lockfile, and no new dependencies', () => {
  const run = (lockTexts, deps = [dep('left-pad')]) => byId(packageChecks({ deps, lockTexts, registry: null, now: NOW }))['package-not-locked'];
  assert.deepEqual(run(new Map([['package-lock.json', '{}']])).items.map((i) => i.name), ['left-pad']);
  const unread = run(new Map([['package-lock.json', null]]));
  assert.deepEqual([unread.checked, unread.applicable, unread.items.length], [false, true, 0]);
  assert.match(unread.reason, /package-lock\.json/);
  const none = run(new Map(), []);
  assert.deepEqual([none.checked, none.applicable, none.reason], [true, false, 'no new dependencies']);
});
