// Rows 6.99 and 6.100. Structured claims: a statement about the architecture, answered
// pass, fail or unproven from the scan, every answer cited.
//
// The fixture is hand-written imports-adapter facts, so every chain, line and
// outcome below is checked against a count done by hand here:
//
//   src/ui/view.js:1   -> src/app/main.js
//   src/app/main.js:1  -> src/lib/math.js
//   src/app/main.js:2  -> package:lodash/fp       (an external component)
//   src/lib/math.js:3  -> src/util/fmt.js
//
// Components are the source directories: src/ui, src/app, src/lib, src/util,
// and the external lodash/fp. So src/ui reaches src/util in three hops, and
// nothing reaches src/ui.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { deriveFromGraph } from '../../model/src/derive.mjs';
import { composeAdapter, parseComposeSubset } from '../../scanner/src/adapters/compose.mjs';
import {
  CALLS_REASON, CLAIM_KINDS, CLAIMS_CLAIM, ClaimError, MAX_CLAIMS, checkClaims, readClaims,
} from '../../explain/src/claims.mjs';

const rev = 'r'.repeat(40);

/** One import statement, as the imports adapter records it. */
const imports = (from, to, line) => ({
  subject: from,
  predicate: 'depends-on',
  object: to,
  provenance: 'statically-derived',
  location: { path: from, lines: [line, line] },
  revision: rev,
});

/** The fixture above, plus any extra facts and gaps, and the model derived from it. */
function syntheticScan({ extra = [], gaps = [] } = {}) {
  const facts = [
    imports('src/app/main.js', 'src/lib/math.js', 1),
    imports('src/app/main.js', 'package:lodash/fp', 2),
    imports('src/lib/math.js', 'src/util/fmt.js', 3),
    imports('src/ui/view.js', 'src/app/main.js', 1),
    ...extra,
  ];
  const model = deriveFromGraph({ schemaVersion: 1, facts, gaps });
  return { facts, gaps, model };
}

/** Check one claim set against a scan, citing the fixture's revision. */
const check = (claims, scan = syntheticScan(), options = {}) => checkClaims({
  claims, model: scan.model, facts: scan.facts, gaps: scan.gaps, revision: rev, ...options,
});

/** The result for a single claim. */
const one = (claim, scan, options) => check([claim], scan, options).results[0];

const DYNAMIC_GAP = { path: 'src/app/dyn.js', reason: 'computed import specifier at line 4', adapter: 'imports' };

test('[6.99] a claims file is read strictly: nine kinds, unknown fields and kinds refused, ids derived and unique', () => {
  assert.deepEqual([...CLAIM_KINDS], ['imports', 'depends-on', 'no-path', 'path-exists', 'no-cycle', 'route-exists',
    'uses-package', 'service-exists', 'calls']);
  const claims = [{ kind: 'imports', from: 'src/app', to: 'src/lib' }, { kind: 'no-cycle' }];
  assert.deepEqual(readClaims(claims), readClaims({ schemaVersion: 1, claims }));

  assert.throws(() => readClaims([{ kind: 'imports', from: 'src/app', to: 'src/lib', form: 'x' }]),
    (error) => error instanceof ClaimError && /claims\[0\].*unknown field "form"/.test(error.message));
  assert.throws(() => readClaims([JSON.parse('{"kind":"no-cycle","__proto__":{}}')]),
    (error) => error instanceof ClaimError && /claims\[0\].*unknown field "__proto__"/.test(error.message));
  assert.throws(() => readClaims([{ kind: 'calls-graph', from: 'a', to: 'b' }]), /unknown claim kind/);
  assert.throws(() => readClaims({ schemaVersion: 2, claims }), ClaimError);
  assert.throws(() => readClaims([]), /checks nothing/);
  assert.throws(() => readClaims({ schemaVersion: 1, claims: [] }), /checks nothing/);
  assert.equal(MAX_CLAIMS, 200);
  assert.throws(() => readClaims(Array.from({ length: 201 }, () => ({ kind: 'no-cycle' }))), ClaimError);

  const ids = readClaims([
    { kind: 'imports', from: 'src/app', to: 'src/lib' },
    { kind: 'no-cycle' },
    { kind: 'imports', from: 'src/app', to: 'src/lib' },
  ]).map((claim) => claim.id);
  assert.deepEqual(ids, ['imports:src/app->src/lib', 'no-cycle:*', 'imports:src/app->src/lib#2']);
  assert.throws(() => readClaims([{ id: 'same', kind: 'no-cycle' }, { id: 'same', kind: 'no-cycle', among: 'src/lib' }]),
    (error) => error instanceof ClaimError && /"same"/.test(error.message));

  assert.throws(() => readClaims([{ kind: 'imports', from: 'a'.repeat(513), to: 'src/lib' }]),
    (error) => error instanceof ClaimError && /at most 512/.test(error.message));
  assert.throws(() => readClaims([{ kind: 'imports', from: 'src/app\nsrc/x', to: 'src/lib' }]),
    (error) => error instanceof ClaimError && /control character/.test(error.message));
});

test('[6.99] imports passes with every import line cited, at file and component level, and a glob endpoint goes through compileGlob', () => {
  const component = one({ kind: 'imports', from: 'src/app', to: 'src/lib' });
  assert.equal(component.outcome, 'pass');
  assert.equal(component.citations[0].cite, 'src/app/main.js:1@' + rev);
  assert.equal(component.citations.length, 1);
  assert.deepEqual(component.blockedBy, []);

  const files = one({ kind: 'imports', from: 'file:src/app/*.js', to: 'file:src/lib/math.js' });
  assert.equal(files.outcome, 'pass');
  assert.equal(files.citations[0].cite, 'src/app/main.js:1@' + rev);

  // A Windows path names the same file, and the claim is read as written with `/`.
  assert.deepEqual(one({ kind: 'imports', from: 'file:src\\app\\main.js', to: 'src/lib' }),
    one({ kind: 'imports', from: 'file:src/app/main.js', to: 'src/lib' }));

  const backwards = one({ kind: 'imports', from: 'src/lib', to: 'src/app' });
  assert.equal(backwards.outcome, 'fail');
  assert.deepEqual(backwards.blockedBy, []);
  assert.deepEqual(backwards.citations, []);

  const external = one({ kind: 'imports', from: 'src/app', to: 'lodash/fp' });
  assert.equal(external.outcome, 'pass');
  assert.equal(external.citations[0].cite, 'src/app/main.js:2@' + rev);

  // A package import lands where the model's own derivation puts it, for every
  // ecosystem prefix: a Ruby gem is the external component `rails`, and a Node
  // builtin is no component at all, even beside a directory that shares its name.
  const ecosystems = syntheticScan({ extra: [
    imports('app/a.rb', 'package:gem:rails', 1),
    imports('fs/read.js', 'src/util/fmt.js', 1),
    imports('src/app/main.js', 'package:fs', 5),
  ] });
  assert.ok(ecosystems.model.components.some((c) => c.id === 'rails') && ecosystems.model.components.some((c) => c.id === 'fs'));
  const gem = one({ kind: 'imports', from: 'app', to: 'rails' }, ecosystems);
  assert.equal(gem.outcome, 'pass');
  assert.equal(gem.citations[0].cite, 'app/a.rb:1@' + rev);
  assert.equal(one({ kind: 'depends-on', from: 'app', to: 'rails' }, ecosystems).outcome, 'pass');
  assert.equal(one({ kind: 'imports', from: 'src/app', to: 'fs' }, ecosystems).outcome, 'fail');
  assert.equal(one({ kind: 'depends-on', from: 'src/app', to: 'fs' }, ecosystems).outcome, 'fail');
});

test('[6.99] a claim naming a component or file that does not exist is an error, never a pass or a fail', () => {
  assert.throws(() => check([{ kind: 'no-path', from: 'src/payments', to: 'src/lib' }]),
    (error) => error instanceof ClaimError
      && /claims\[0\] \(no-path:src\/payments->src\/lib\).*matches no component/.test(error.message));
  assert.throws(() => check([{ kind: 'imports', from: 'file:src/nope/**', to: 'src/lib' }]),
    (error) => error instanceof ClaimError && /claims\[0\].*matches no file/.test(error.message));
  // One bad claim among good ones rejects the set: nothing is evaluated.
  assert.throws(() => check([
    { kind: 'imports', from: 'src/app', to: 'src/lib' },
    { kind: 'no-cycle' },
    { kind: 'depends-on', from: 'src/ui', to: 'src/paymnets' },
  ]), (error) => error instanceof ClaimError && /claims\[2\] \(depends-on:src\/ui->src\/paymnets\).*matches no component/.test(error.message));
});

test('[6.99] a negative claim with an unread file in reach is unproven and names the gap, and passes only when the gap is acknowledged with a reason', () => {
  const scan = syntheticScan({ gaps: [DYNAMIC_GAP] });
  const blocked = one({ kind: 'no-path', from: 'src/util', to: 'src/ui' }, scan);
  assert.equal(blocked.outcome, 'unproven');
  assert.equal(blocked.blockedBy.length, 1);
  assert.equal(blocked.blockedBy[0].cite, 'src/app/dyn.js:4@' + rev);
  assert.equal(blocked.blockedBy[0].reason, DYNAMIC_GAP.reason);

  const acknowledgements = [{ path: 'src/app/dyn.js', reasonContains: 'computed import specifier',
    because: 'the specifier only ever names a locale file under src/app/locales' }];
  const acknowledged = one({ kind: 'no-path', from: 'src/util', to: 'src/ui' }, scan, { acknowledgements });
  assert.equal(acknowledged.outcome, 'pass');
  assert.equal(acknowledged.restsOnAcknowledgements, 1);
  assert.match(acknowledged.reason, /rests on that judgement/);
  assert.deepEqual(acknowledged.blockedBy, []);

  // A route gap says nothing about imports, so it cannot hold a claim back.
  const routeOnly = syntheticScan({ gaps: [{ path: 'src/app/routes.js', reason: 'computed route path at line 9', adapter: 'routes' }] });
  const clean = one({ kind: 'no-path', from: 'src/util', to: 'src/ui' }, routeOnly);
  assert.equal(clean.outcome, 'pass');
  assert.equal(clean.restsOnAcknowledgements, undefined);

  // A gap in src/app cannot hide an import FROM src/util.
  const elsewhere = one({ kind: 'imports', from: 'src/util', to: 'src/app' }, scan);
  assert.equal(elsewhere.outcome, 'fail');
  assert.deepEqual(elsewhere.blockedBy, []);
  // The same gap does hold back a claim about what src/app imports.
  assert.equal(one({ kind: 'imports', from: 'src/app', to: 'src/util' }, scan).outcome, 'unproven');
});

test('[6.99] path-exists and no-path answer with the cited chain, depends-on reads one relationship, and no-cycle is restricted to a selector', () => {
  const path = one({ kind: 'path-exists', from: 'src/ui', to: 'src/util' });
  assert.equal(path.outcome, 'pass');
  assert.deepEqual(path.chain, ['src/ui', 'src/app', 'src/lib', 'src/util']);
  assert.deepEqual(path.citations.map((citation) => citation.cite),
    ['src/ui/view.js:1@' + rev, 'src/app/main.js:1@' + rev, 'src/lib/math.js:3@' + rev]);

  const short = one({ kind: 'path-exists', from: 'src/ui', to: 'src/util', maxHops: 2 });
  assert.equal(short.outcome, 'fail');
  assert.match(short.reason, /within 2 hops/);

  const forbidden = one({ kind: 'no-path', from: 'src/ui', to: 'src/util' });
  assert.equal(forbidden.outcome, 'fail');
  assert.deepEqual(forbidden.chain, ['src/ui', 'src/app', 'src/lib', 'src/util']);
  assert.deepEqual(forbidden.citations, path.citations);

  // A hop whose relationship records no evidence is named, never dropped from the count.
  const plain = syntheticScan();
  const authored = { ...plain, model: { ...plain.model, relationships: [...plain.model.relationships,
    { id: 'authored-util-ui', from: 'src/util', to: 'src/ui', evidenceRefs: [], sources: [] }] } };
  const uncited = one({ kind: 'path-exists', from: 'src/lib', to: 'src/ui' }, authored);
  assert.deepEqual(uncited.chain, ['src/lib', 'src/util', 'src/ui']);
  assert.deepEqual(uncited.citations.map((citation) => citation.cite), ['src/lib/math.js:3@' + rev]);
  assert.match(uncited.reason, /No evidence is recorded for 1 hop\(s\): src\/util -> src\/ui\./);

  const direct = one({ kind: 'depends-on', from: 'src/ui', to: 'src/app' });
  assert.equal(direct.outcome, 'pass');
  assert.equal(direct.citations[0].cite, 'src/ui/view.js:1@' + rev);
  assert.equal(one({ kind: 'depends-on', from: 'src/ui', to: 'src/lib' }).outcome, 'fail');

  const cyclic = syntheticScan({ extra: [imports('src/util/fmt.js', 'src/lib/math.js', 1)] });
  const cycle = one({ kind: 'no-cycle', among: 'src/lib' }, cyclic);
  assert.equal(cycle.outcome, 'fail');
  assert.match(cycle.reason, /^1 cycle\(s\) among "src\/lib"/);
  assert.deepEqual(cycle.members, ['src/lib', 'src/util']);
  assert.ok(cycle.citations.some((citation) => citation.cite === 'src/util/fmt.js:1@' + rev));
  assert.ok(cycle.citations.some((citation) => citation.cite === 'src/lib/math.js:3@' + rev));
  assert.equal(one({ kind: 'no-cycle', among: 'src/ui' }, cyclic).outcome, 'pass');
});

test('[6.99] calls is always unproven and says Mirofy has no call graph, whatever the code holds', () => {
  const claims = [{ kind: 'calls', from: 'PaymentService', to: 'Ledger' }];
  const report = check(claims);
  const [result] = report.results;
  assert.equal(result.outcome, 'unproven');
  assert.equal(result.reason, CALLS_REASON);
  assert.deepEqual(result.citations, []);
  assert.deepEqual(result.blockedBy, []);
  assert.equal(report.ok, false);
  assert.equal(check(claims, syntheticScan(), { allowUnproven: true }).ok, true);
});

// Agents send claim sets over MCP, and a slow set blocks the server for every
// later request. 300 modules of 30 files, each file importing 10 others: 90,000
// imports. m000-m099 import one another; m100-m299 import into m000-m099 and
// nothing imports them, so every no-path below walks the whole model.
test('[6.99] two hundred claims over a scan of 90,000 imports answer in under two seconds, each claim reading only its own edges', () => {
  const pad = (n, width) => String(n).padStart(width, '0');
  const file = (module, index) => `src/m${pad(module, 3)}/f${pad(index, 2)}.js`;
  const facts = [];
  for (let module = 0; module < 300; module += 1) {
    for (let index = 0; index < 30; index += 1) {
      for (let k = 0; k < 10; k += 1) {
        const target = (module * 7 + index * 3 + k * 13 + 1) % 100;
        facts.push(imports(file(module, index), file(target, (index + k) % 30), k + 1));
      }
    }
  }
  assert.equal(facts.length, 90000);
  const scan = { facts, gaps: [], model: deriveFromGraph({ schemaVersion: 1, facts, gaps: [] }) };

  // Odd claims name a module nothing imports, so they fail.
  const importClaims = Array.from({ length: 200 }, (_, n) => ({ kind: 'imports', from: `src/m${pad(100 + n, 3)}`,
    to: `src/m${pad(n % 2 ? 200 + (n % 100) : n % 100, 3)}` }));
  let started = performance.now();
  const imported = check(importClaims, scan);
  const importMs = performance.now() - started;

  // The same answers, counted the slow way: every import line from the one module into the other.
  for (const [n, claim] of importClaims.entries()) {
    const expected = facts.filter((fact) => fact.subject.startsWith(`${claim.from}/`) && fact.object.startsWith(`${claim.to}/`))
      .map((fact) => `${fact.subject}:${fact.location.lines[0]}@${rev}`);
    const result = imported.results[n];
    assert.equal(result.outcome, expected.length ? 'pass' : 'fail', claim.from);
    assert.deepEqual(result.citations.map((citation) => citation.cite), [...new Set(expected)].sort((a, b) => {
      const [pa, la] = a.split(':'); const [pb, lb] = b.split(':');
      return pa < pb ? -1 : pa > pb ? 1 : parseInt(la, 10) - parseInt(lb, 10);
    }));
  }
  assert.ok(imported.passed > 0 && imported.failed > 0, 'both outcomes are exercised');

  const noPathClaims = Array.from({ length: 200 }, (_, n) => ({ kind: 'no-path', from: '*', to: `src/m${pad(100 + n, 3)}` }));
  started = performance.now();
  const unreached = check(noPathClaims, scan);
  const noPathMs = performance.now() - started;
  assert.equal(unreached.passed, 200, 'nothing imports m100-m299');

  assert.ok(importMs < 2000, `200 imports claims took ${Math.round(importMs)} ms`);
  assert.ok(noPathMs < 2000, `200 no-path claims took ${Math.round(noPathMs)} ms`);
});

test('[6.99] the claims report is deterministic and never counts unproven as passing', () => {
  const claims = [
    { kind: 'imports', from: 'src/app', to: 'src/lib' },
    { kind: 'no-path', from: 'src/util', to: 'src/ui' },
    { kind: 'path-exists', from: 'src/ui', to: 'src/util' },
    { kind: 'depends-on', from: 'src/ui', to: 'src/lib' },
    { kind: 'no-cycle' },
    { kind: 'calls', from: 'a', to: 'b' },
    { kind: 'imports', from: 'src/lib', to: 'src/app' },
  ];
  const gaps = [DYNAMIC_GAP, { path: null, reason: 'scan stopped at the file cap', adapter: null },
    { path: 'src/ui/x.js', reason: 'unreadable: EACCES', adapter: 'imports' }];
  const scan = syntheticScan({ extra: [imports('src/util/fmt.js', 'src/lib/math.js', 1)], gaps });
  const report = check(claims, scan);

  // The same scan read in another order: a fixed permutation, so a failure reproduces.
  const permute = (list) => list.map((item, i) => ({ item, key: (i * 7 + 3) % (list.length + 5) }))
    .sort((a, b) => a.key - b.key).map((entry) => entry.item);
  const facts = permute(scan.facts).reverse();
  const shuffled = { facts, gaps: [...gaps].reverse(), model: deriveFromGraph({ schemaVersion: 1, facts, gaps }) };
  assert.deepEqual(check(claims, shuffled), report);

  assert.deepEqual(report.results.map((result) => result.kind), claims.map((claim) => claim.kind));
  assert.equal(report.passed + report.failed + report.unproven, report.total);
  assert.equal(report.total, claims.length);
  assert.ok(report.unproven > 0);
  assert.equal(report.passed, report.results.filter((result) => result.outcome === 'pass').length);
  assert.equal(report.ok, false);
  assert.equal(report.revision, rev);
  assert.equal(report.outstandingGaps, 3);
  assert.equal(report.claim, CLAIMS_CLAIM);
});

// Row 6.100. Claims about routes, packages and Compose services. Each is
// answered from the facts its reader writes, and each says unproven where the
// reader's silence is not evidence: the route reader knows six receivers and
// composes no mount prefix, so a route it did not find may still exist.

// The [2.12] Compose file, with a service that sets only its environment:
// before row 6.100 such a service produced no fact at all.
const COMPOSE = `version: "3.9"
services:
  web:
    image: nginx:1.25
    ports:
      - "80:80"
      - "443:443"
    depends_on:
      - api
  api:
    build:
      context: ./api
    ports:
      - "8080:8080"
    depends_on:
      - db
  db:
    image: postgres:16
  worker:
    environment:
      - MODE=batch
networks:
  default:
    driver: bridge
`;
const lineOf = (text, line) => text.split('\n').indexOf(line) + 1;

/** The Compose reader's facts for COMPOSE, stamped with the fixture's revision as runAdapter would. */
async function composeFacts() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-claims-compose-'));
  try {
    fs.writeFileSync(path.join(dir, 'docker-compose.yml'), COMPOSE);
    const result = await composeAdapter.scan({ repoRoot: dir, revision: rev });
    return { ...result, facts: result.facts.map((fact) => ({ ...fact, revision: rev, adapter: 'compose' })) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

test('[6.100] the Compose reader records each service it declares, with the line of its key', async () => {
  const result = await composeFacts();
  const declared = result.facts.filter((fact) => fact.predicate === 'declares-service');
  assert.deepEqual(declared.map((fact) => `${fact.subject} ${fact.predicate} ${fact.object}`), [
    'web declares-service docker-compose.yml',
    'api declares-service docker-compose.yml',
    'db declares-service docker-compose.yml',
    'worker declares-service docker-compose.yml',
  ]);
  assert.equal(lineOf(COMPOSE, '  web:'), 3);
  assert.deepEqual(declared[0].location, { path: 'docker-compose.yml', lines: [3, 3] });
  assert.deepEqual(declared[3].location.lines, [lineOf(COMPOSE, '  worker:'), lineOf(COMPOSE, '  worker:')]);
  for (const fact of result.facts) assert.equal(fact.provenance, 'config-derived');
  // The service is declared before what it runs, publishes and depends on.
  const said = result.facts.map((fact) => `${fact.subject} ${fact.predicate}`);
  assert.ok(said.indexOf('web declares-service') < said.indexOf('web runs-image'));
  assert.ok(said.indexOf('api declares-service') < said.indexOf('api builds-from'));
  // `worker` sets only its environment, and still is a declared service.
  assert.deepEqual(result.facts.filter((fact) => fact.subject === 'worker').map((fact) => fact.predicate), ['declares-service']);
  assert.deepEqual(result.gaps, []);
});

test('[6.100] service-exists passes with the line, fails only when every Compose file in the tree was read cleanly, and is unproven otherwise', async () => {
  const compose = await composeFacts();
  const scan = syntheticScan({ extra: compose.facts });
  const files = ['docker-compose.yml', 'src/app/main.js'];
  const service = (name, over = scan, options = { files }) => one({ kind: 'service-exists', service: name }, over, options);

  const worker = service('worker');
  assert.equal(worker.outcome, 'pass');
  assert.deepEqual(worker.citations.map((citation) => citation.cite), [`docker-compose.yml:${lineOf(COMPOSE, '  worker:')}@${rev}`]);
  assert.deepEqual(worker.blockedBy, []);
  // Found is found, whether or not the file list is known.
  assert.equal(service('worker', scan, { files: null }).outcome, 'pass');

  const missing = service('cache');
  assert.equal(missing.outcome, 'fail');
  assert.match(missing.reason, /"docker-compose\.yml"/);
  assert.deepEqual(missing.citations, []);
  assert.deepEqual(missing.blockedBy, []);

  // A Compose file the reader never opens: the service could be declared there.
  const elsewhere = service('cache', scan, { files: [...files, 'deploy/compose.prod.yml'] });
  assert.equal(elsewhere.outcome, 'unproven');
  assert.match(elsewhere.reason, /"deploy\/compose\.prod\.yml"/);

  // A construct the reader would not guess at: the service could be behind it.
  const anchor = { path: 'docker-compose.yml', reason: 'YAML anchor or merge key at line 4; this adapter reads a subset and will not guess', adapter: 'compose' };
  const anchored = service('cache', syntheticScan({ extra: compose.facts, gaps: [anchor] }));
  assert.equal(anchored.outcome, 'unproven');
  assert.deepEqual(anchored.blockedBy.map((gap) => gap.cite), ['docker-compose.yml:4@' + rev]);
  // Acknowledged with a reason, the gap lets the claim fail, and the claim says what it rests on.
  const acknowledged = service('cache', syntheticScan({ extra: compose.facts, gaps: [anchor] }),
    { files, acknowledgements: [{ path: 'docker-compose.yml', reasonContains: 'anchor', because: 'the anchor only shares logging options' }] });
  assert.equal(acknowledged.outcome, 'fail');
  assert.equal(acknowledged.restsOnAcknowledgements, 1);

  // The file list unknown: whether some Compose file went unread cannot be told.
  const unknown = service('cache', scan, { files: null });
  assert.equal(unknown.outcome, 'unproven');

  // No Compose file at all is evidence: nothing declares any service.
  const none = service('cache', syntheticScan(), { files: ['src/app/main.js', 'src/lib/math.js'] });
  assert.equal(none.outcome, 'fail');
  assert.match(none.reason, /no Compose file/);

  // The same scan in another order answers the same, byte for byte.
  const reversed = { ...scan, facts: [...scan.facts].reverse() };
  assert.deepEqual(check([{ kind: 'service-exists', service: 'cache' }, { kind: 'service-exists', service: 'web' }], reversed, { files }),
    check([{ kind: 'service-exists', service: 'cache' }, { kind: 'service-exists', service: 'web' }], scan, { files }));
});

/** One route registration, as the routes adapter records it. */
const exposes = (file, object, line, provenance = 'statically-derived') => ({
  subject: file,
  predicate: 'exposes',
  object,
  provenance,
  location: { path: file, ...(line ? { lines: [line, line] } : {}) },
  revision: rev,
});

test('[6.100] route-exists never answers fail: it passes on a registration as written and is unproven when none is read', () => {
  const routes = [
    exposes('src/server.js', 'GET /users/:id', 5),
    exposes('src/server.js', 'ALL /health', 9),
    exposes('pages/api/orders.js', 'ANY /api/orders', null, 'config-derived'),
  ];
  const routeGap = { path: 'src/app/routes.js', reason: 'computed route path at line 9; the exposed path cannot be known statically', adapter: 'routes' };
  const scan = syntheticScan({ extra: routes, gaps: [routeGap] });
  const route = (claim) => one({ kind: 'route-exists', ...claim }, scan);

  const get = route({ method: 'GET', path: '/users/:id' });
  assert.equal(get.outcome, 'pass');
  assert.deepEqual(get.citations.map((citation) => citation.cite), ['src/server.js:5@' + rev]);
  assert.deepEqual(get.blockedBy, []);
  // An api or server receiver can be an HTTP client: a pass is a registration as read, to check at its line.
  assert.match(get.reason, /HTTP client/);
  // A trailing slash names the same route, and no method means any.
  const slash = route({ path: '/users/:id/' });
  assert.equal(slash.outcome, 'pass');
  assert.equal(slash.citations[0].cite, 'src/server.js:5@' + rev);
  // A registration for every method answers for each.
  assert.equal(route({ method: 'POST', path: '/health' }).outcome, 'pass');
  const orders = route({ method: 'delete', path: '/api/orders' });
  assert.equal(orders.outcome, 'pass');
  // A Next.js pages route has no line, and none is guessed.
  assert.deepEqual(orders.citations.map((citation) => citation.cite), ['pages/api/orders.js@' + rev]);

  // Registered under a router whose mount prefix the reader does not compose.
  const prefixed = route({ method: 'GET', path: '/api/users/:id' });
  assert.equal(prefixed.outcome, 'unproven');
  assert.match(prefixed.reason, /mount prefix/);
  assert.equal(prefixed.candidates[0].cite, 'src/server.js:5@' + rev);
  assert.deepEqual(prefixed.blockedBy.map((gap) => gap.cite), ['src/app/routes.js:9@' + rev]);

  // The same path under another method is named, never counted.
  const put = route({ method: 'PUT', path: '/users/:id' });
  assert.equal(put.outcome, 'unproven');
  assert.deepEqual(put.candidates.map((citation) => citation.cite), ['src/server.js:5@' + rev]);

  const nowhere = route({ method: 'GET', path: '/nowhere' });
  assert.equal(nowhere.outcome, 'unproven');
  assert.match(nowhere.reason, /app, router, server, api, fastify, express/);
  assert.match(nowhere.reason, /Next\.js route files/);
  assert.equal(nowhere.candidates, undefined);

  assert.throws(() => check([{ kind: 'route-exists', method: 'FETCH', path: '/users' }]), ClaimError);
  assert.throws(() => check([{ kind: 'route-exists', path: 'users' }]), ClaimError);

  const all = check(['/users/:id', '/health', '/api/orders', '/api/users/:id', '/nowhere', '/']
    .flatMap((p) => [{ kind: 'route-exists', path: p }, ...['GET', 'POST', 'ALL'].map((method) => ({ kind: 'route-exists', method, path: p }))]), scan);
  assert.equal(all.failed, 0);
  assert.ok(all.results.every((result) => result.outcome !== 'fail'));
  // The same registrations in another order answer the same, byte for byte.
  const reversed = { ...scan, facts: [...scan.facts].reverse() };
  assert.deepEqual(check(all.results.map((result) => ({ kind: 'route-exists', ...result.claim })), reversed), all);
});

test('[6.100] uses-package passes on an import of the package or a subpath, cites the line, and fails only with no gap that could hide an import', () => {
  const scan = syntheticScan({ extra: [
    imports('src/lib/math.js', 'package:@scope/pkg/sub', 4),
    imports('src/lib/math.js', 'package:node:fs', 5),
    imports('src/util/fmt.js', 'package:gem:rails', 2),
  ] });
  const uses = (claim, over = scan) => one({ kind: 'uses-package', ...claim }, over);

  const lodash = uses({ package: 'lodash' });
  assert.equal(lodash.outcome, 'pass');
  assert.deepEqual(lodash.citations.map((citation) => citation.cite), ['src/app/main.js:2@' + rev]);
  assert.equal(uses({ package: 'lodash/fp' }).outcome, 'pass');
  // A prefix of a name is not the package: `lod` is not `lodash`.
  const lod = uses({ package: 'lod' });
  assert.equal(lod.outcome, 'fail');
  assert.deepEqual(lod.blockedBy, []);
  assert.equal(uses({ package: 'lodash/f' }).outcome, 'fail');
  const scoped = uses({ package: '@scope/pkg' });
  assert.equal(scoped.outcome, 'pass');
  assert.equal(scoped.citations[0].cite, 'src/lib/math.js:4@' + rev);
  assert.equal(uses({ package: '@scope' }).outcome, 'fail');
  // A Node builtin answers to either spelling; a gem to its name, as the model draws it, and as written.
  assert.equal(uses({ package: 'fs' }).citations[0].cite, 'src/lib/math.js:5@' + rev);
  assert.equal(uses({ package: 'node:fs' }).outcome, 'pass');
  assert.equal(uses({ package: 'rails' }).citations[0].cite, 'src/util/fmt.js:2@' + rev);
  assert.equal(uses({ package: 'gem:rails' }).outcome, 'pass');

  // Scoped to where it is imported from.
  assert.equal(uses({ package: 'lodash', from: 'src/app' }).outcome, 'pass');
  assert.equal(uses({ package: 'lodash', from: 'file:src/app/*.js' }).outcome, 'pass');
  const fromUi = uses({ package: 'lodash', from: 'src/ui' });
  assert.equal(fromUi.id, 'uses-package:lodash@src/ui');
  assert.equal(fromUi.outcome, 'fail');
  assert.deepEqual(fromUi.blockedBy, []);

  // An unread import in scope could be the one; outside the scope it could not.
  const gap = { path: 'src/ui/view.js', reason: 'computed import specifier at line 3', adapter: 'imports' };
  const gapped = syntheticScan({ extra: [imports('src/lib/math.js', 'package:@scope/pkg/sub', 4)], gaps: [gap] });
  const blocked = uses({ package: 'lodash', from: 'src/ui' }, gapped);
  assert.equal(blocked.outcome, 'unproven');
  assert.deepEqual(blocked.blockedBy.map((ref) => ref.cite), ['src/ui/view.js:3@' + rev]);
  assert.equal(uses({ package: 'left-pad' }, gapped).outcome, 'unproven');
  assert.equal(uses({ package: 'left-pad', from: 'src/lib' }, gapped).outcome, 'fail');
  // The gap does not hold back an import that was read.
  assert.equal(uses({ package: 'lodash' }, gapped).outcome, 'pass');
});

test('[6.100] a Compose file that includes others, or a service that extends one, is a gap, so service-exists answers unproven, not fail', async () => {
  // Compose has read `include:` since v2.20: the services of infra/db.yaml are
  // part of the project, and that file is not named like a Compose file.
  const included = `include:
  - infra/db.yaml
services:
  web:
    image: nginx:1.25
    extends:
      file: common.yml
      service: base
`;
  const { gaps } = parseComposeSubset(included, 'docker-compose.yml');
  assert.deepEqual(gaps.map((gap) => gap.reason.split(';')[0]), ['include at line 1 names other Compose files',
    'extends at line 6 in service "web"']);
  // A deeper `include` or `extends` key is not the construct: only the top level and a service's own keys.
  assert.deepEqual(parseComposeSubset('services:\n  web:\n    labels:\n      include: x\n', 'c.yml').gaps, []);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-claims-include-'));
  let result;
  try {
    fs.writeFileSync(path.join(dir, 'docker-compose.yml'), included);
    result = await composeAdapter.scan({ repoRoot: dir, revision: rev });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
  const facts = result.facts.map((fact) => ({ ...fact, revision: rev, adapter: 'compose' }));
  const scan = syntheticScan({ extra: facts, gaps: result.gaps.map((gap) => ({ ...gap, adapter: 'compose' })) });
  const files = ['docker-compose.yml', 'infra/db.yaml', 'common.yml', 'src/app/main.js'];
  const db = one({ kind: 'service-exists', service: 'db' }, scan, { files });
  assert.equal(db.outcome, 'unproven');
  assert.deepEqual(db.blockedBy.map((gap) => gap.cite), ['docker-compose.yml:1@' + rev, 'docker-compose.yml:6@' + rev]);
  assert.equal(one({ kind: 'service-exists', service: 'web' }, scan, { files }).outcome, 'pass');

  // A root Compose file with no declaration and no gap: not read, or read by a scanner older than declarations.
  const old = syntheticScan({ extra: facts.filter((fact) => fact.predicate !== 'declares-service') });
  const stale = one({ kind: 'service-exists', service: 'db' }, old, { files: ['docker-compose.yml'] });
  assert.equal(stale.outcome, 'unproven');
  assert.match(stale.reason, /declares no service the reader recorded: .*or the scan predates service declarations/);
  // A file list that names no Compose file while the scan declares services does not describe this scan.
  const mismatch = one({ kind: 'service-exists', service: 'db' }, scan, { files: ['src/app/main.js'] });
  assert.equal(mismatch.outcome, 'unproven');
  assert.doesNotMatch(mismatch.reason, /there is no Compose file/);
});

test('[6.100] uses-package answers unproven, not fail, where a reader shortens the names it records or spells them otherwise: Java, .NET and PHP', () => {
  const read = (adapter) => (from, to, line) => ({ ...imports(from, to, line), adapter });
  const java = read('java');
  const csharp = read('csharp');
  const php = read('php');
  const go = read('go');
  const scan = syntheticScan({ extra: [
    // The Java reader keeps three segments: com.fasterxml.jackson.databind.ObjectMapper is recorded so.
    java('src/jvm/App.java', 'package:com.fasterxml.jackson', 3),
    java('src/jvm/App.java', 'package:jdk:java.util', 4),
    // The C# reader records the namespace a using names, as written.
    csharp('src/net/Program.cs', 'package:Newtonsoft.Json.Linq', 2),
    // The PHP reader keeps two namespace segments.
    php('src/web/index.php', 'package:Illuminate\\Support', 5),
    // A Go module path is recorded whole.
    go('src/svc/main.go', 'package:github.com/gin-gonic/gin', 6),
  ] });
  const uses = (claim, over = scan) => one({ kind: 'uses-package', ...claim }, over);

  // Java: a recorded name and the parts before it pass; a deeper name is beyond the scan.
  assert.equal(uses({ package: 'com.fasterxml.jackson' }).citations[0].cite, 'src/jvm/App.java:3@' + rev);
  assert.equal(uses({ package: 'com.fasterxml' }).outcome, 'pass');
  const databind = uses({ package: 'com.fasterxml.jackson.databind' });
  assert.equal(databind.outcome, 'unproven');
  assert.match(databind.reason, /"com\.fasterxml\.jackson" only that far/);
  assert.deepEqual(databind.candidates.map((c) => c.cite), ['src/jvm/App.java:3@' + rev]);
  assert.equal(uses({ package: 'java.util' }).outcome, 'pass');
  assert.equal(uses({ package: 'java.util.concurrent' }).outcome, 'unproven');
  // A Maven coordinate is not spelled like a package.
  const maven = uses({ package: 'com.google.guava:guava' });
  assert.equal(maven.outcome, 'unproven');
  assert.match(maven.reason, /java reader records packages/);
  // A package name spelled like the reader's own, with no import of it anywhere, is a fail.
  assert.equal(uses({ package: 'org.slf4j' }).outcome, 'fail');

  // C#: a namespace finds the namespaces inside it.
  assert.equal(uses({ package: 'Newtonsoft.Json' }).citations[0].cite, 'src/net/Program.cs:2@' + rev);
  assert.equal(uses({ package: 'Newtonsoft.Json.Linq' }).outcome, 'pass');
  assert.equal(uses({ package: 'Serilog' }).outcome, 'fail');

  // PHP: namespaces at a backslash; a Composer name cannot be compared with them.
  assert.equal(uses({ package: 'Illuminate\\Support' }).citations[0].cite, 'src/web/index.php:5@' + rev);
  assert.equal(uses({ package: 'Illuminate' }).outcome, 'pass');
  const composer = uses({ package: 'laravel/framework' });
  assert.equal(composer.outcome, 'unproven');
  assert.match(composer.reason, /php reader records namespaces/);
  assert.equal(uses({ package: 'Illuminate\\Support\\Str' }).outcome, 'unproven');
  // Scoped away from the PHP files, the same spelling is compared and fails.
  assert.equal(uses({ package: 'laravel/framework', from: 'src/app' }).outcome, 'fail');

  // Go records the module path whole, so an organisation finds its modules, and a deeper path is a real fail.
  assert.equal(uses({ package: 'github.com/gin-gonic' }).citations[0].cite, 'src/svc/main.go:6@' + rev);
  assert.equal(uses({ package: 'github.com/gin-gonic/gin' }).outcome, 'pass');
  assert.equal(uses({ package: 'github.com/gin-gonic/gin/binding', from: 'file:src/svc/**' }).outcome, 'fail');
  // Over the whole repository the PHP files are in scope, and a name with a `/` could be a Composer name.
  assert.equal(uses({ package: 'github.com/gin-gonic/gin/binding' }).outcome, 'unproven');
  // An npm name holding a `.` is its own package, not a part of another.
  const npm = syntheticScan({ extra: [{ ...imports('src/app/main.js', 'package:lodash.debounce', 7), adapter: 'imports' }] });
  assert.equal(uses({ package: 'lodash.debounce' }, npm).outcome, 'pass');
  assert.deepEqual(uses({ package: 'lodash' }, npm).citations.map((c) => c.cite), ['src/app/main.js:2@' + rev]);
});
