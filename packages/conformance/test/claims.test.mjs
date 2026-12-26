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

  const direct = one({ kind: 'depends-on', from: 'src/ui', to: 'src/app' });
  assert.equal(direct.outcome, 'pass');
  assert.equal(direct.citations[0].cite, 'src/ui/view.js:1@' + rev);
  assert.equal(one({ kind: 'depends-on', from: 'src/ui', to: 'src/lib' }).outcome, 'fail');

  const cyclic = syntheticScan({ extra: [imports('src/util/fmt.js', 'src/lib/math.js', 1)] });
  const cycle = one({ kind: 'no-cycle', among: 'src/lib' }, cyclic);
  assert.equal(cycle.outcome, 'fail');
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
