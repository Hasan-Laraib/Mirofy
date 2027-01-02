import { test } from 'node:test';
import assert from 'node:assert/strict';

import { POPULAR } from '../../explain/src/popular-packages.mjs';
import { lookalike, newDependencies, notLocked, packageChecks, readPrivateRegistries, registryCheck } from '../../explain/src/packages-check.mjs';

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
  for (const name of ['requests', 'django', 'python-dateutil', 'typing-extensions', 'ruamel-yaml']) assert.ok(POPULAR.pypi.has(name), name);
});

test('look-alike names', () => {
  assert.deepEqual(lookalike('expresss', 'npm', []), { target: 'express', reason: 'edit-distance' });
  assert.equal(lookalike('express', 'npm', []), null);
  assert.deepEqual(lookalike('exrpess', 'npm', []), { target: 'express', reason: 'edit-distance' });
  assert.deepEqual(lookalike('Python_Dateutil2', 'pypi', []), { target: 'python-dateutil', reason: 'edit-distance' });
  assert.deepEqual(lookalike('lodash-debounce', 'npm', []), { target: 'lodash.debounce', reason: 'edit-distance' });
  assert.deepEqual(lookalike('@evil/react', 'npm', []), { target: 'react', reason: 'scope' });
  assert.deepEqual(lookalike('acme-billling', 'npm', ['acme-billing']), { target: 'acme-billing', reason: 'declared' });
});

test('names that are not look-alikes', () => {
  // A registry treats these spellings as the same project.
  for (const name of ['Python_Dateutil', 'Django', 'PyYAML', 'typing_extensions', 'Typing.Extensions', 'ruamel.yaml']) assert.equal(lookalike(name, 'pypi', []), null, name);
  assert.equal(lookalike('Acme.Billing_Core', 'pypi', ['acme-billing-core']), null);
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

test('private registries are read from configuration texts', () => {
  const read = (entries, manifests) => readPrivateRegistries(new Map(entries), manifests);
  const none = { npm: { all: false, scopes: [] }, pypi: false };
  assert.deepEqual(read([]), none);
  assert.deepEqual(read([['.npmrc', 'save-exact=true\n# registry=https://x.example\n//x.example/:_authToken=t\nregistry=https://registry.npmjs.org/\n']]), none);
  assert.deepEqual(read([['.npmrc', '@acme:registry=https://npm.acme.example\r\n']]).npm, { all: false, scopes: ['@acme'] });
  assert.equal(read([['.npmrc', 'registry = https://npm.acme.example']]).npm.all, true);
  assert.equal(read([['web/.npmrc', 'registry=https://npm.acme.example']], ['web/package.json']).npm.all, true);
  assert.equal(read([['docs/.npmrc', 'registry=https://npm.acme.example']], ['web/package.json']).npm.all, false);
  assert.equal(read([['.npmrc', null]]).npm.all, true);
  for (const [file, text] of [
    ['pip.conf', ''], ['ci/pip.ini', '[global]'], ['pyproject.toml', '[[tool.poetry.source]]\nname = "acme"'],
    ['pyproject.toml', '[[tool.uv.index]]\nurl = "https://x.example"'], ['requirements.txt', '--index-url https://x.example/simple'],
    ['requirements-dev.txt', '--extra-index-url=https://x.example/simple'], ['requirements.txt', '-i https://x.example/simple'],
  ]) assert.equal(read([[file, text]]).pypi, true, `${file} ${text}`);
  assert.equal(read([['requirements.txt', 'six\n--index-url https://pypi.org/simple'], ['pyproject.toml', '[tool.poetry]']]).pypi, false);
});

test('a name with a private registry is never sent out and never reads as not found', async () => {
  const seen = [];
  const fetch = async (url) => { seen.push(url); return json(404, {}); };
  const deps = [dep('@acme/secret'), dep('@other/open'), dep('plain'), dep('internal-lib', { ecosystem: 'pypi' })];
  const run = (privateRegistries, extra = {}) => registryCheck(deps, { fetch, now: NOW, privateRegistries, ...extra });
  const reason = 'a private registry is configured for this name; not looked up';

  const scoped = await run({ npm: { all: false, scopes: ['@acme'] }, pypi: true }, { max: 2 });
  assert.deepEqual(scoped.map((r) => [r.name, r.status, r.reason]), [
    ['@acme/secret', 'private', reason], ['@other/open', 'not-found', undefined], ['plain', 'not-found', undefined], ['internal-lib', 'private', reason],
  ]);
  assert.deepEqual(seen, ['https://registry.npmjs.org/@other%2Fopen', 'https://registry.npmjs.org/plain']);

  seen.length = 0;
  const all = await run({ npm: { all: true, scopes: [] }, pypi: false });
  assert.deepEqual(all.map((r) => r.status), ['private', 'private', 'private', 'not-found']);
  assert.deepEqual(seen, ['https://pypi.org/pypi/internal-lib/json']);

  // Not looked up is not unread: the names that were looked up still decide, and the rest are listed.
  const checks = byId(packageChecks({ deps, registry: scoped, lockTexts: new Map(), now: NOW }));
  const check = checks['package-not-found'];
  assert.deepEqual([check.items.map((i) => i.name), check.checked, check.applicable], [['@other/open', 'plain'], true, true]);
  assert.deepEqual(check.notLookedUp, [
    { ecosystem: 'npm', name: '@acme/secret', reason }, { ecosystem: 'pypi', name: 'internal-lib', reason },
  ]);
  assert.equal(checks['package-brand-new'].checked, true);
  assert.deepEqual(checks['package-brand-new'].notLookedUp, check.notLookedUp);

  // Every new name private: nothing to look up, so the checks do not apply.
  const secret = [dep('@acme/secret'), dep('internal-lib', { ecosystem: 'pypi' })];
  const none = await registryCheck(secret, { fetch, now: NOW, privateRegistries: { npm: { all: false, scopes: ['@acme'] }, pypi: true } });
  for (const id of ['package-not-found', 'package-brand-new']) {
    const entry = byId(packageChecks({ deps: secret, registry: none, lockTexts: new Map(), now: NOW }))[id];
    assert.deepEqual([entry.checked, entry.applicable, entry.reason, entry.items], [true, false, 'every new name is served by a private registry', []], id);
    assert.equal(entry.notLookedUp.length, 2, id);
  }
  // A failed read is still unread, beside a private name.
  const failed = /** @type {any[]} */ ([{ ecosystem: 'npm', name: '@acme/secret', status: 'private', created: null, fetchedAt: '', reason },
    { ecosystem: 'npm', name: 'plain', status: 'error', created: null, fetchedAt: '', reason: 'timeout' }]);
  const mixed = byId(packageChecks({ deps: [dep('@acme/secret'), dep('plain')], registry: failed, lockTexts: new Map(), now: NOW }))['package-not-found'];
  assert.equal(mixed.checked, false);
  assert.match(mixed.reason, /could not look up plain: timeout/);
  assert.doesNotMatch(mixed.reason, /secret/);
});

test('uv index settings in pyproject.toml and uv.toml are private PyPI', () => {
  const pypi = (file, text) => readPrivateRegistries(new Map([[file, text]])).pypi;
  for (const [file, text] of [
    ['pyproject.toml', '[tool.uv]\nindex-url = "https://x.example/simple"'],
    ['pyproject.toml', '[tool.uv]\nextra-index-url = [\n  "https://x.example/simple",\n]'],
    ['pyproject.toml', '[tool.uv.pip]\nextra-index-url = ["https://pypi.org/simple", "https://x.example/simple"]'],
    ['pyproject.toml', '[tool.uv]\nindex = [{ url = "https://x.example/simple" }]'],
    ['pyproject.toml', '[[tool.uv.index]]\nname = "acme"\nurl = "https://x.example/simple"'],
    ['uv.toml', 'index-url = "https://x.example/simple"'], ['svc/uv.toml', 'extra-index-url = ["https://x.example/simple"]'],
    ['uv.toml', '[[index]]\nurl = "https://x.example/simple"'], ['uv.toml', '[pip]\nindex-url = "https://x.example/simple"'],
  ]) assert.equal(pypi(file, text), true, `${file} ${text}`);
  assert.equal(pypi('uv.toml', 'index-url = "https://pypi.org/simple"\n# index-url = "https://x.example"'), false);
  assert.equal(pypi('pyproject.toml', '[tool.other]\nindex-url = "https://x.example"'), false);
});

test('an .npmrc in any directory from the root down to a manifest applies', () => {
  const read = (file) => readPrivateRegistries(new Map([[file, 'registry=https://x.example']]), ['apps/web/ui/package.json']).npm.all;
  for (const file of ['.npmrc', 'apps/.npmrc', 'apps/web/.npmrc', 'apps/web/ui/.npmrc']) assert.equal(read(file), true, file);
  for (const file of ['apps/api/.npmrc', 'apps/web/ui/src/.npmrc']) assert.equal(read(file), false, file);
});

test('yarn and bun registry settings are read like .npmrc', () => {
  const read = (file, text) => readPrivateRegistries(new Map([[file, text]]), ['package.json']).npm;
  const all = { all: true, scopes: [] };
  const acme = { all: false, scopes: ['@acme'] };
  const none = { all: false, scopes: [] };
  assert.deepEqual(read('.yarnrc.yml', 'nodeLinker: pnp\nnpmRegistryServer: "https://x.example"\n'), all);
  assert.deepEqual(read('.yarnrc.yml', 'npmScopes:\n  acme:\n    npmRegistryServer: https://x.example # ours\n  open:\n    npmRegistryServer: "https://registry.yarnpkg.com"\n'), acme);
  assert.deepEqual(read('.yarnrc.yml', 'npmRegistryServer: https://registry.npmjs.org\n'), none);
  assert.deepEqual(read('.yarnrc', 'registry "https://x.example"\n'), all);
  assert.deepEqual(read('.yarnrc', '"@acme:registry" "https://x.example"\n'), acme);
  assert.deepEqual(read('.yarnrc', 'registry "https://registry.yarnpkg.com"\n'), none);
  assert.deepEqual(read('bunfig.toml', '[install]\nregistry = "https://x.example"\n'), all);
  assert.deepEqual(read('bunfig.toml', '[install]\nregistry = { url = "https://x.example", token = "t" }\n'), all);
  assert.deepEqual(read('bunfig.toml', '[install.registry]\nurl = "https://x.example"\n'), all);
  assert.deepEqual(read('bunfig.toml', '[install.scopes]\nacme = "https://x.example"\n"@open" = "https://registry.npmjs.org/"\n'), acme);
  assert.deepEqual(read('bunfig.toml', '[install.scopes.acme]\ntoken = "t"\nurl = "https://x.example"\n'), acme);
  assert.deepEqual(read('bunfig.toml', '[install]\nregistry = "https://registry.npmjs.org"\n[test]\nregistry = "https://x.example"\n'), none);
});

test('a scoped package in a lockfile is not the unscoped one', () => {
  for (const text of ['  /@types/react/18.2.0:\n', '  resolved "https://registry.yarnpkg.com/@types/react/-/react-18.2.0.tgz"\n', '"node_modules/@types/react": {}']) {
    assert.equal(notLocked({ dep: dep('react'), lockTexts: new Map([['pnpm-lock.yaml', text]]) }), true, text);
  }
  assert.equal(notLocked({ dep: dep('@types/react'), lockTexts: new Map([['pnpm-lock.yaml', '  /@types/react/18.2.0:\n']]) }), false);
});

test('a requirements file beside a Python lockfile says why it is not matched', () => {
  const six = dep('six', { ecosystem: 'pypi', path: 'svc/requirements.txt' });
  const check = (lockTexts) => byId(packageChecks({ deps: [six], lockTexts, registry: null, now: NOW }))['package-not-locked'];
  const beside = check(new Map([['svc/uv.lock', ''], ['poetry.lock', '']]));
  assert.deepEqual([beside.applicable, beside.reason], [false, 'locked by uv.lock, poetry.lock; requirements files are not matched against it']);
  assert.equal(check(new Map([['poetry.lock', '']])).reason, 'locked by poetry.lock; requirements files are not matched against it');
  assert.equal(check(new Map()).reason, 'no lockfile');
});

test('optional dependencies and Poetry groups are listed as not read', () => {
  const after = [
    '[project]', 'dependencies = []', '[project.optional-dependencies]', 'dev = ["a-one"]',
    '[tool.poetry.group.docs.dependencies]', 'b-two = "1"', '[tool.poetry.dev-dependencies]', 'c-three = "1"',
  ].join('\n');
  const out = newDependencies({ changes: [{ status: 'added', path: 'pyproject.toml' }], manifests: [{ path: 'pyproject.toml', before: null, after }], headSha: HEAD });
  assert.deepEqual(out.deps, []);
  assert.deepEqual(out.notRead, [
    'pyproject.toml [project.optional-dependencies]', 'pyproject.toml [tool.poetry.dev-dependencies]', 'pyproject.toml [tool.poetry.group.docs.dependencies]',
  ]);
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
