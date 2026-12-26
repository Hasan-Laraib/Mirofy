// Row 6.99. Structured claims: a statement about the architecture, answered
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
import { performance } from 'node:perf_hooks';
import { deriveFromGraph } from '../../model/src/derive.mjs';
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
