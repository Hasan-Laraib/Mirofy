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
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { deriveFromGraph } from '../../model/src/derive.mjs';
import { composeAdapter, parseComposeSubset } from '../../scanner/src/adapters/compose.mjs';
import {
  CALLS_REASON, CLAIM_KINDS, CLAIMS_CLAIM, ClaimError, MAX_CLAIMS, checkClaims, readClaims,
} from '../../explain/src/claims.mjs';
import { CLAIMS_UNPROVEN_LINE } from '../../explain/src/claims-view.mjs';
import {
  IMPORT_READER_EXTENSIONS, IMPORT_READER_EXTENSIONS_ANY_CASE, IMPORT_READER_FILENAMES, UNWALKED_DIRS, isInertFile, readByName,
} from '../../explain/src/claims-scan.mjs';
import { SKIP_DIRS } from '../../scanner/src/files.mjs';
import { SOURCE_EXTENSIONS } from '../../scanner/src/adapters/imports.mjs';
import { PYTHON_EXTENSIONS } from '../../scanner/src/adapters/python.mjs';
import { GO_EXTENSIONS } from '../../scanner/src/adapters/go.mjs';
import { JAVA_EXTENSIONS } from '../../scanner/src/adapters/java.mjs';
import { RUST_EXTENSIONS } from '../../scanner/src/adapters/rust.mjs';
import { KOTLIN_EXTENSIONS } from '../../scanner/src/adapters/kotlin.mjs';
import { CPP_EXTENSIONS } from '../../scanner/src/adapters/cpp.mjs';
import { CSHARP_EXTENSIONS } from '../../scanner/src/adapters/csharp.mjs';
import { PHP_EXTENSIONS } from '../../scanner/src/adapters/php.mjs';
import { RUBY_EXTENSIONS, RUBY_FILENAMES } from '../../scanner/src/adapters/ruby.mjs';
import { TOOLS, handleMessage } from '../../mcp/src/server.mjs';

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
test('[6.99] two hundred claims over a scan of 90,000 imports answer in under two seconds (six on CI, best of three), each claim reading only its own edges, component by component and file by file', () => {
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

  // A wall-clock budget on a shared machine: a scheduler or GC pause is
  // transient and an algorithmic regression is not, so each set is timed up to
  // three times and judged by its best run. On CI (shared runners, three test
  // files at once) the bound is 6 s; the per-claim walk this replaced took
  // 2.7-6.8 s alone on a desktop, so a regression of that class still fails.
  const BUDGET_MS = process.env.CI ? 6000 : 2000;
  const timed = (claims) => {
    let best = Infinity;
    let report = null;
    for (let attempt = 0; attempt < 3 && best >= BUDGET_MS; attempt += 1) {
      const start = performance.now();
      report = check(claims, scan);
      best = Math.min(best, performance.now() - start);
    }
    return { report, ms: best };
  };

  // Odd claims name a module nothing imports, so they fail.
  const importClaims = Array.from({ length: 200 }, (_, n) => ({ kind: 'imports', from: `src/m${pad(100 + n, 3)}`,
    to: `src/m${pad(n % 2 ? 200 + (n % 100) : n % 100, 3)}` }));
  const { report: imported, ms: importMs } = timed(importClaims);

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
  const { report: unreached, ms: noPathMs } = timed(noPathClaims);
  assert.equal(unreached.passed, 200, 'nothing imports m100-m299');

  assert.ok(importMs < BUDGET_MS, `200 imports claims took ${Math.round(importMs)} ms at best`);
  assert.ok(noPathMs < BUDGET_MS, `200 no-path claims took ${Math.round(noPathMs)} ms at best`);

  // The same budget file by file (re-review N1): a module glob to a module glob,
  // a component to a glob, and every component to a glob, each 200 distinct claims.
  const globToGlob = timed(Array.from({ length: 200 }, (_, n) => ({ kind: 'no-path',
    from: `file:src/m${pad(100 + n, 3)}/**`, to: `file:src/m${pad(200 + (n % 100), 3)}/**` })));
  assert.equal(globToGlob.report.passed, 200, 'nothing imports m200-m299');
  const moduleToGlob = timed(Array.from({ length: 200 }, (_, n) => ({ kind: 'no-path',
    from: `src/m${pad(100 + n, 3)}`, to: `file:src/m${pad(200 + (n % 100), 3)}/f${pad(n % 30, 2)}.js` })));
  assert.equal(moduleToGlob.report.passed, 200);
  const everyToGlob = timed(Array.from({ length: 200 }, (_, n) => ({ kind: 'no-path',
    from: '*', to: `file:src/m${pad(100 + (n % 200), 3)}/**` })));
  assert.equal(everyToGlob.report.passed, 200, 'nothing imports m100-m299');
  // Paths that exist, found and cited file by file, each hop an import the scan holds.
  const reachable = timed(Array.from({ length: 200 }, (_, n) => ({ kind: 'path-exists',
    from: `file:src/m${pad(100 + n, 3)}/f00.js`, to: `file:src/m${pad(n % 100, 3)}/**` })));
  const held = new Set(facts.map((fact) => `${fact.subject}->${fact.object}`));
  for (const result of reachable.report.results) {
    assert.equal(result.outcome, 'pass', result.reason);
    for (let i = 0; i + 1 < result.chain.length; i += 1) assert.ok(held.has(`${result.chain[i]}->${result.chain[i + 1]}`), result.chain.join(' -> '));
  }
  const fromAnyToFile = timed(Array.from({ length: 200 }, (_, n) => ({ kind: 'no-path',
    from: '*', to: `file:src/m${pad(n % 100, 3)}/f${pad(n % 30, 2)}.js` })));
  assert.equal(fromAnyToFile.report.failed, 200, 'every module 0-99 file is imported');
  for (const [name, run] of Object.entries({ globToGlob, moduleToGlob, everyToGlob, reachable, fromAnyToFile })) {
    assert.ok(run.ms < BUDGET_MS, `200 file-level claims (${name}) took ${Math.round(run.ms)} ms at best`);
  }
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

// Review C1: a `file:` endpoint was turned into the component that owns it,
// so two files of one component (every pair in a one-package repository) never
// had a path between them, and a chain that left the component and came back
// was skipped. `no-path file:src/ui/** -> file:src/db/**` held forever.
test('[6.99] path-exists and no-path with a file endpoint walk the imports file by file, in a one-package repository and through a chain that leaves its component and comes back', () => {
  const single = (() => {
    const facts = [imports('src/a.js', 'src/b.js', 1)];
    return { facts, gaps: [], model: deriveFromGraph({ schemaVersion: 1, facts, gaps: [] }) };
  })();
  assert.deepEqual(single.model.components.map((component) => component.id), ['src'], 'one component holds both files');
  const a2b = check([
    { kind: 'no-path', from: 'file:src/a.js', to: 'file:src/b.js' },
    { kind: 'imports', from: 'file:src/a.js', to: 'file:src/b.js' },
    { kind: 'path-exists', from: 'file:src/a.js', to: 'file:src/b.js' },
  ], single).results;
  assert.deepEqual(a2b.map((result) => result.outcome), ['fail', 'pass', 'pass'], 'the three claims agree');
  assert.deepEqual(a2b[0].chain, ['src/a.js', 'src/b.js']);
  assert.deepEqual(a2b[0].citations.map((citation) => citation.cite), ['src/a.js:1@' + rev]);
  assert.deepEqual(a2b[2].chain, ['src/a.js', 'src/b.js']);
  assert.match(a2b[2].reason, /in 1 hop\(s\)/);
  const b2a = check([
    { kind: 'no-path', from: 'file:src/b.js', to: 'file:src/a.js' },
    { kind: 'path-exists', from: 'file:src/b.js', to: 'file:src/a.js' },
  ], single).results;
  assert.deepEqual(b2a.map((result) => result.outcome), ['pass', 'fail']);
  assert.deepEqual(b2a[0].blockedBy, []);

  // Out of src/x and back: a -> src/y/c.js -> b. And src/x/a2.js imports
  // nothing, though another file of its component reaches src/y.
  const facts = [
    imports('src/x/a.js', 'src/y/c.js', 1),
    imports('src/y/c.js', 'src/x/b.js', 2),
    imports('src/x/d.js', 'src/y/c.js', 3),
    imports('src/x/a2.js', 'package:lodash', 4),
  ];
  const loop = { facts, gaps: [], model: deriveFromGraph({ schemaVersion: 1, facts, gaps: [] }) };
  const back = one({ kind: 'no-path', from: 'file:src/x/a.js', to: 'file:src/x/b.js' }, loop);
  assert.equal(back.outcome, 'fail');
  assert.deepEqual(back.chain, ['src/x/a.js', 'src/y/c.js', 'src/x/b.js']);
  assert.deepEqual(back.citations.map((citation) => citation.cite), ['src/x/a.js:1@' + rev, 'src/y/c.js:2@' + rev]);
  const within = one({ kind: 'path-exists', from: 'file:src/x/a.js', to: 'file:src/x/b.js', maxHops: 1 }, loop);
  assert.equal(within.outcome, 'fail');
  assert.match(within.reason, /within 1 hops.*\(the shortest takes 2\)/);
  // A file that imports nothing reaches nothing, whatever its component does.
  assert.equal(one({ kind: 'no-path', from: 'file:src/x/a2.js', to: 'src/y' }, loop).outcome, 'pass');
  assert.equal(one({ kind: 'no-path', from: 'src/x', to: 'src/y' }, loop).outcome, 'fail', 'between components the model still answers');
  // A component endpoint stands for every file it owns; a package is reached by its import.
  assert.deepEqual(one({ kind: 'path-exists', from: 'src/y', to: 'file:src/x/b.js' }, loop).chain, ['src/y/c.js', 'src/x/b.js']);
  assert.deepEqual(one({ kind: 'path-exists', from: 'file:src/x/**', to: 'lodash' }, loop).chain, ['src/x/a2.js', 'lodash']);

  // A gap that could hide an import blocks the walk only where the walk can go.
  const gapped = (gap) => ({ ...loop, gaps: [gap] });
  const inReach = one({ kind: 'no-path', from: 'file:src/x/b.js', to: 'file:src/x/a.js' },
    gapped({ path: 'src/x/b.js', reason: 'computed import specifier at line 7', adapter: 'imports' }));
  assert.equal(inReach.outcome, 'unproven');
  assert.deepEqual(inReach.blockedBy.map((ref) => ref.cite), ['src/x/b.js:7@' + rev]);
  const outOfReach = one({ kind: 'no-path', from: 'file:src/x/b.js', to: 'file:src/x/a.js' },
    gapped({ path: 'src/x/d.js', reason: 'computed import specifier at line 7', adapter: 'imports' }));
  assert.equal(outOfReach.outcome, 'pass');
  assert.deepEqual(outOfReach.blockedBy, []);
  const anywhere = one({ kind: 'path-exists', from: 'file:src/x/b.js', to: 'file:src/x/a.js' },
    gapped({ path: null, reason: 'scan stopped at the file cap', adapter: null }));
  assert.equal(anywhere.outcome, 'unproven');

  // Files no component owns are still files: the walk needs no component.
  const rootFacts = [imports('a.js', 'b.js', 1)];
  const root = { facts: rootFacts, gaps: [], model: deriveFromGraph({ schemaVersion: 1, facts: rootFacts, gaps: [] }) };
  assert.equal(one({ kind: 'path-exists', from: 'file:a.js', to: 'file:b.js' }, root).outcome, 'pass');
  assert.equal(one({ kind: 'no-path', from: 'file:b.js', to: 'file:a.js' }, root).outcome, 'pass');
});

// Review I2: a file no import reader reads (a .lua, a .vue) has no import
// facts, and its silence was read as "imports nothing" with "No unread file
// could hide one".
test('[6.99] a file endpoint or scope over files no import reader reads is unproven and names them, never a fail', () => {
  const files = ['src/app.lua', 'src/util.lua', 'src/components/Nav.vue', 'src/components/nav.js',
    'src/app/main.js', 'src/lib/math.js', 'src/ui/view.js', 'src/util/fmt.js'];
  const scan = syntheticScan({ extra: [imports('src/components/nav.js', 'src/components/Nav.vue', 1)] });
  const lua = one({ kind: 'imports', from: 'file:src/app.lua', to: 'file:src/util.lua' }, scan, { files });
  assert.equal(lua.outcome, 'unproven');
  assert.deepEqual(lua.blockedBy.map((ref) => ref.path), ['src/app.lua']);
  assert.match(lua.blockedBy[0].reason, /no import reader reads this file \(\.lua\)/);
  assert.doesNotMatch(lua.reason, /No unread file could hide one/);

  const vue = one({ kind: 'uses-package', package: 'pinia', from: 'file:src/components/**' }, scan, { files });
  assert.equal(vue.outcome, 'unproven');
  assert.deepEqual(vue.blockedBy.map((ref) => ref.path), ['src/components/Nav.vue']);
  // Scoped to the files a reader reads, the same absence is a fail.
  assert.equal(one({ kind: 'uses-package', package: 'pinia', from: 'file:src/components/*.js' }, scan, { files }).outcome, 'fail');

  // A walk that reaches an unread file cannot see past it.
  const walk = one({ kind: 'no-path', from: 'file:src/components/nav.js', to: 'file:src/app.lua' }, scan, { files });
  assert.equal(walk.outcome, 'unproven');
  assert.deepEqual(walk.blockedBy.map((ref) => ref.path), ['src/components/Nav.vue']);

  // Where the scan says which files it analysed (the receipt does), that set decides:
  // a .lua file a reader analysed and found nothing in is read.
  const analysed = ['src/app.lua', 'src/app/main.js', 'src/lib/math.js', 'src/ui/view.js', 'src/util/fmt.js'];
  const read = one({ kind: 'imports', from: 'file:src/app.lua', to: 'file:src/util.lua' }, scan, { files, analysed });
  assert.equal(read.outcome, 'fail');
  assert.deepEqual(read.blockedBy, []);
  const notAnalysed = one({ kind: 'imports', from: 'file:src/ui/*.js', to: 'file:src/util.lua' }, scan, { files, analysed: ['src/app.lua'] });
  // src/ui/view.js has an import fact, so it was read whatever the set says.
  assert.equal(notAnalysed.outcome, 'fail');

  // The names claims count as read are the names the readers open, and the directories the scanner skips.
  const sorted = (list) => [...list].sort();
  assert.deepEqual(sorted(IMPORT_READER_EXTENSIONS), sorted([...SOURCE_EXTENSIONS, ...PYTHON_EXTENSIONS, ...GO_EXTENSIONS,
    ...JAVA_EXTENSIONS, ...RUST_EXTENSIONS, ...KOTLIN_EXTENSIONS, ...CSHARP_EXTENSIONS, ...RUBY_EXTENSIONS]));
  assert.deepEqual(sorted(IMPORT_READER_EXTENSIONS_ANY_CASE), sorted([...CPP_EXTENSIONS, ...PHP_EXTENSIONS]));
  assert.deepEqual(sorted(IMPORT_READER_FILENAMES), sorted(RUBY_FILENAMES));
  assert.deepEqual(sorted(UNWALKED_DIRS), sorted(SKIP_DIRS));
  for (const file of ['src/a.ts', 'lib/x.HPP', 'Gemfile', 'app/views/Index.PHP']) assert.equal(readByName(file), true, file);
  for (const file of ['src/a.lua', 'src/App.vue', 'README.md', '.github/x.js', 'scan/a.js', 'src/node_modules/x.js', 'src/a.JS']) {
    assert.equal(readByName(file), false, file);
  }

  // An unread file a human has looked at can be acknowledged like any gap.
  const acknowledged = one({ kind: 'imports', from: 'file:src/app.lua', to: 'file:src/util.lua' }, scan, { files,
    acknowledgements: [{ path: 'src/app.lua', reasonContains: 'no import reader', because: 'app.lua is a config table with no require at all' }] });
  assert.equal(acknowledged.outcome, 'fail');
  assert.equal(acknowledged.restsOnAcknowledgements, 1);
});

// Re-review N2: a stylesheet, an image or a README holds no import a reader
// models, so its silence is evidence. Counted unread, they made every walk
// from a file that imports its CSS unproven, and `no-path ui -> db` could
// never pass the gate in a frontend repository.
test('[6.99] asset and data files count as read and importing nothing, so a file walk through an imported stylesheet answers, while a .vue file stays unread', () => {
  const files = ['src/ui/view.js', 'src/ui/view.css', 'src/ui/logo.svg', 'src/ui/README.md', 'src/ui/strings.json',
    'src/ui/Card.vue', 'src/db/client.js', 'src/db/schema.sql.txt', 'Dockerfile', 'LICENSE', '.gitignore'];
  const facts = [
    imports('src/ui/view.js', 'src/ui/view.css', 1),
    imports('src/ui/view.js', 'src/ui/logo.svg', 2),
    imports('src/ui/view.js', 'src/ui/strings.json', 3),
    imports('src/db/client.js', 'package:pg', 1),
  ];
  const scan = { facts, gaps: [], model: deriveFromGraph({ schemaVersion: 1, facts, gaps: [] }) };
  const claim = (kind, from, to) => one({ kind, from, to }, scan, { files });
  const narrow = claim('no-path', 'file:src/ui/view.js', 'file:src/db/client.js');
  assert.equal(narrow.outcome, 'pass', narrow.reason);
  assert.deepEqual(narrow.blockedBy, []);
  assert.equal(claim('path-exists', 'file:src/ui/view.js', 'file:src/db/client.js').outcome, 'fail');
  // A glob over the directory reads its README, logo and stylesheet as files that import nothing.
  const noVue = files.filter((file) => file !== 'src/ui/Card.vue');
  assert.equal(one({ kind: 'no-path', from: 'file:src/ui/**', to: 'file:src/db/**' }, scan, { files: noVue }).outcome, 'pass');
  assert.equal(one({ kind: 'imports', from: 'file:src/ui/**', to: 'file:src/db/**' }, scan, { files: noVue }).outcome, 'fail');
  assert.equal(one({ kind: 'uses-package', package: 'pg', from: 'file:src/ui/**' }, scan, { files: noVue }).outcome, 'fail');
  // The same with the receipt's analysed set, which names only the files import readers opened.
  const analysed = ['src/ui/view.js', 'src/db/client.js'];
  assert.equal(one({ kind: 'no-path', from: 'file:src/ui/view.js', to: 'file:src/db/client.js' }, scan, { files, analysed }).outcome, 'pass');
  // A .vue file is source no reader opens: a glob holding it stays unproven, and names only it.
  const withVue = one({ kind: 'no-path', from: 'file:src/ui/**', to: 'file:src/db/**' }, scan, { files });
  assert.equal(withVue.outcome, 'unproven');
  assert.deepEqual(withVue.blockedBy.map((ref) => ref.path), ['src/ui/Card.vue']);
  for (const file of ['a.css', 'a.SCSS', 'a.less', 'a.svg', 'a.PNG', 'a.woff2', 'a.json', 'a.md', 'a.yml', 'a.toml', 'a.html',
    'a.wasm', 'a.map', 'yarn.lock', 'Dockerfile', 'LICENSE', '.gitignore']) {
    assert.equal(isInertFile(file), true, file);
  }
  for (const file of ['a.vue', 'a.svelte', 'a.astro', 'a.lua', 'a.sh', 'a.unknownext', '.eslintrc.cjs']) assert.equal(isInertFile(file), false, file);
});

// Re-review I2 (the rest): a repository-wide or component-scoped negative
// uses-package said "No unread file could hide one" in a Vue repository
// where only .vue files import pinia.
test('[6.100] a repository- or component-scoped uses-package is unproven when the scope holds source no reader opens, naming those files, and a definite answer otherwise', () => {
  const read = (adapter) => (from, to, line) => ({ ...imports(from, to, line), adapter });
  const node = read('imports');
  const facts = [node('src/main.js', 'src/App.vue', 1), node('src/main.js', 'package:vue', 2), node('src/util.js', 'package:dayjs', 1)];
  const scan = { facts, gaps: [], model: deriveFromGraph({ schemaVersion: 1, facts, gaps: [] }) };
  const files = ['src/main.js', 'src/util.js', 'src/App.vue', 'src/components/Store.vue', 'src/main.css', 'README.md', 'scripts/release.sh'];
  const repo = one({ kind: 'uses-package', package: 'pinia' }, scan, { files });
  assert.equal(repo.outcome, 'unproven', repo.reason);
  assert.deepEqual(repo.blockedBy.map((ref) => ref.path), ['src/App.vue', 'src/components/Store.vue']);
  assert.doesNotMatch(repo.reason, /No unread file could hide one/);
  const component = one({ kind: 'uses-package', package: 'pinia', from: 'src' }, scan, { files });
  assert.equal(component.outcome, 'unproven');
  assert.deepEqual(component.blockedBy.map((ref) => ref.path), ['src/App.vue', 'src/components/Store.vue']);
  // Assets, docs and a shell script import no package: without the .vue files, absence is evidence.
  const plain = one({ kind: 'uses-package', package: 'pinia' }, scan,
    { files: files.filter((file) => !file.endsWith('.vue')) });
  assert.equal(plain.outcome, 'fail', plain.reason);
  assert.match(plain.reason, /No unread file could hide one/);
  // The receipt's analysed set decides the same way: a .vue file is not in it.
  assert.equal(one({ kind: 'uses-package', package: 'pinia' }, scan, { files, analysed: ['src/main.js', 'src/util.js'] }).outcome, 'unproven');
  // A component-scoped imports claim still answers at the component's grain.
  assert.equal(one({ kind: 'uses-package', package: 'dayjs' }, scan, { files }).outcome, 'pass');
});

// Re-review M-b: one Python file in a JavaScript repository made every
// repository-wide negative uses-package unproven.
test('[6.100] a Python or Ruby file makes only a name that could be its distribution or gem unproven, and only when it imports a package at all', () => {
  const read = (adapter) => (from, to, line) => ({ ...imports(from, to, line), adapter });
  const node = read('imports');
  const python = read('python');
  const ruby = read('ruby');
  const js = [node('src/main.js', 'package:react', 1)];
  const scanOf = (facts) => ({ facts, gaps: [], model: deriveFromGraph({ schemaVersion: 1, facts, gaps: [] }) });
  const uses = (name, facts) => one({ kind: 'uses-package', package: name }, scanOf(facts));
  // A script that imports only the standard library imports no distribution.
  assert.equal(uses('moment', [...js, python('tools/gen.py', 'package:python:os', 1)]).outcome, 'fail');
  // One that imports a package could import any distribution under another name...
  const withRequests = [...js, python('tools/gen.py', 'package:requests', 1)];
  const moment = uses('moment', withRequests);
  assert.equal(moment.outcome, 'unproven');
  assert.match(moment.reason, /the python reader records import names/);
  // ...but never one spelled as no distribution can be.
  for (const name of ['@vue/reactivity', 'lodash/fp', 'github.com/pkg/errors', 'com.example:lib']) {
    assert.equal(uses(name, withRequests).outcome, 'fail', name);
  }
  assert.equal(uses('@vue/reactivity', [...js, ruby('Rakefile', 'package:gem:rake', 1)]).outcome, 'fail');
  assert.equal(uses('rspec-core', [...js, ruby('Rakefile', 'package:gem:rake', 1)]).outcome, 'unproven');
});

// Re-review 2, R2: an extensionless executable is code. Read as inert, an
// Express bin/www that requires the app made `no-path file:bin/** ->
// file:src/db.js` pass while the path existed.
test('[6.99] a file with no extension is unread unless it is a known non-code name, so a bin script that requires the code holds a walk back', () => {
  const files = ['bin/www', 'app.js', 'src/db.js', 'LICENSE', 'README', 'Dockerfile', '.npmrc'];
  const facts = [imports('app.js', 'src/db.js', 3), imports('app.js', 'package:express', 1)];
  const scan = { facts, gaps: [], model: deriveFromGraph({ schemaVersion: 1, facts, gaps: [] }) };
  const ask = (claim) => one(claim, scan, { files });
  for (const claim of [
    { kind: 'no-path', from: 'file:bin/**', to: 'file:src/db.js' },
    { kind: 'no-path', from: 'file:bin/www', to: 'file:app.js' },
    { kind: 'imports', from: 'file:bin/www', to: 'file:app.js' },
    { kind: 'uses-package', package: 'express', from: 'file:bin/**' },
  ]) {
    const answer = ask(claim);
    assert.equal(answer.outcome, 'unproven', `${claim.kind} ${claim.from}: ${answer.reason}`);
    assert.deepEqual(answer.blockedBy.map((ref) => ref.path), ['bin/www']);
    assert.match(answer.blockedBy[0].reason, /no extension/);
  }
  // Not package source: a repository-wide claim is not held back by it.
  assert.equal(ask({ kind: 'uses-package', package: 'koa' }).outcome, 'fail');
  for (const file of ['LICENSE', 'LICENCE', 'COPYING', 'NOTICE', 'AUTHORS', 'README', 'CHANGELOG', 'CODEOWNERS', 'VERSION',
    'Dockerfile', 'Containerfile', 'Makefile', 'Procfile', 'docs/License', '.gitignore', '.npmrc', '.env', 'Gemfile.lock']) {
    assert.equal(isInertFile(file), true, file);
  }
  for (const file of ['bin/www', 'bin/rails', 'bin/setup', 'scripts/release', 'Jenkinsfile', 'Vagrantfile', 'Podfile', 'BUILD', 'a.mdx', 'a.ipynb']) {
    assert.equal(isInertFile(file), false, file);
  }
});

// Final verify review C1 and C2: a component path claim said "No unread file
// could hide one" over a .vue file the component owns, and over an import of
// `@/ui/view` the scan recorded as a package it could not resolve.
test('[6.99] a component path-exists or no-path is held back by an unread .vue or .mdx file a component owns and by an import the scan could not resolve, each named', () => {
  const files = ['src/ui/view.js', 'src/app/main.js', 'src/lib/math.js', 'src/util/fmt.js', 'src/util/README.md', 'src/util/run.sh'];
  const plain = syntheticScan();
  const ask = (claim, scan = plain, list = files) => one(claim, scan, { files: list });
  const noPath = { kind: 'no-path', from: 'src/util', to: 'src/ui' };
  const pathExists = { kind: 'path-exists', from: 'src/util', to: 'src/ui' };
  // Documents and shell scripts import nothing a path could run through.
  assert.equal(ask(noPath).outcome, 'pass');
  assert.equal(ask(pathExists).outcome, 'fail');
  for (const file of ['src/util/Widget.vue', 'src/util/notes.mdx', 'src/util/Page.svelte']) {
    for (const claim of [noPath, pathExists]) {
      const answer = ask(claim, plain, [...files, file]);
      assert.equal(answer.outcome, 'unproven', `${claim.kind} with ${file}: ${answer.reason}`);
      assert.deepEqual(answer.blockedBy.map((ref) => ref.path), [file]);
      assert.match(answer.reason, /1 unread file\(s\) could hide one/);
    }
  }
  // A .vue file no component owns lies on no path between two components.
  assert.equal(ask(noPath, plain, [...files, 'site/Landing.vue']).outcome, 'pass');

  for (const specifier of ['@/ui/view', '~/ui/view', '~ui/view', '#ui/view', '/src/ui/view.js', './missing']) {
    const aliased = syntheticScan({ extra: [imports('src/util/fmt.js', `package:${specifier}`, 5)] });
    for (const claim of [noPath, pathExists, { kind: 'no-path', from: 'file:src/util/**', to: 'file:src/ui/**' }]) {
      const answer = ask(claim, aliased);
      assert.equal(answer.outcome, 'unproven', `${specifier} ${claim.kind} ${claim.from}: ${answer.reason}`);
      // A file: scope also counts every file in it no reader opened, the shell script included.
      const also = claim.from.startsWith('file:') ? [`src/util/run.sh@${rev}`] : [];
      assert.deepEqual(answer.blockedBy.map((ref) => ref.cite), [`src/util/fmt.js:5@${rev}`, ...also], specifier);
      assert.ok(answer.blockedBy[0].reason.includes(JSON.stringify(specifier)), answer.blockedBy[0].reason);
    }
  }
  // A package name, scoped or not, is a package: it hides no path inside the repository.
  for (const name of ['left-pad', '@scope/pkg/sub']) {
    assert.equal(ask(noPath, syntheticScan({ extra: [imports('src/util/fmt.js', `package:${name}`, 5)] })).outcome, 'pass', name);
  }
  // The same gap given by the caller is named once.
  const given = syntheticScan({ extra: [imports('src/util/fmt.js', 'package:@/ui/view', 5)] });
  const twice = one(noPath, { ...given, gaps: [{ path: 'src/util/fmt.js', adapter: 'imports',
    reason: ask(noPath, given).blockedBy[0].reason }] }, { files });
  assert.equal(twice.blockedBy.length, 1);
});

// Re-review of the verify fixes: one template-only .vue file no tail reaches
// held back every contradiction in the repository. A hidden import can only
// leave a component the tail already reaches, so only those are counted.
test('[6.99] what no reader followed holds a component path or cycle answer back only in the components the tail reaches', () => {
  const files = ['src/ui/view.js', 'src/app/main.js', 'src/lib/math.js', 'src/util/fmt.js'];
  const plain = syntheticScan();
  const ask = (claim, scan = plain, options = {}) => one(claim, scan, { files, ...options });
  const noPath = { kind: 'no-path', from: 'src/lib', to: 'src/ui' };
  const pathExists = { kind: 'path-exists', from: 'src/lib', to: 'src/ui' };
  const withFiles = (...more) => ({ files: [...files, ...more] });
  // src/lib reaches src/util and nothing else: a .vue file in src/app or src/ui cannot hide its path.
  for (const claim of [noPath, pathExists]) {
    const unreached = ask(claim, plain, withFiles('src/app/Page.vue', 'src/ui/Card.svelte'));
    assert.equal(unreached.outcome, claim.kind === 'no-path' ? 'pass' : 'fail', unreached.reason);
    assert.deepEqual(unreached.blockedBy, []);
    assert.match(unreached.reason, /No unread file could hide one/);
    const reached = ask(claim, plain, withFiles('src/app/Page.vue', 'src/util/Widget.vue', 'src/lib/notes.mdx'));
    assert.equal(reached.outcome, 'unproven', reached.reason);
    assert.deepEqual(reached.blockedBy.map((ref) => ref.path), ['src/lib/notes.mdx', 'src/util/Widget.vue']);
  }
  // An unresolved import in a reached component holds the answer back; one in an unreached component does not.
  const aliasIn = (file) => syntheticScan({ extra: [imports(file, 'package:@/ui/view', 9)] });
  assert.deepEqual(ask(noPath, aliasIn('src/util/fmt.js')).blockedBy.map((ref) => ref.cite), [`src/util/fmt.js:9@${rev}`]);
  assert.equal(ask(noPath, aliasIn('src/app/main.js')).outcome, 'pass');
  assert.equal(ask(pathExists, aliasIn('src/app/main.js')).outcome, 'fail');
  // The same for unresolved imports the caller passes (a scan side's list); a workspace package by name is its component.
  const given = (path, workspace = false) => ({ unresolved: [{ path, specifier: 'shop-api', line: 7, workspace }] });
  assert.deepEqual(ask(noPath, plain, given('src/util/fmt.js')).blockedBy.map((ref) => ref.cite), [`src/util/fmt.js:7@${rev}`]);
  assert.match(ask(noPath, plain, given('src/util/fmt.js')).blockedBy[0].reason, /^import of "shop-api" at line 7 was not resolved/);
  assert.equal(ask(noPath, plain, given('src/app/main.js')).outcome, 'pass');
  assert.equal(ask(noPath, plain, given('src/util/fmt.js', true)).outcome, 'pass');
  // A cycle among src/lib can only close through what src/lib reaches.
  const cycle = { kind: 'no-cycle', among: 'src/lib' };
  assert.equal(ask(cycle, plain, withFiles('src/ui/Card.vue')).outcome, 'pass');
  const held = ask(cycle, plain, withFiles('src/ui/Card.vue', 'src/util/Widget.vue'));
  assert.equal(held.outcome, 'unproven');
  assert.deepEqual(held.blockedBy.map((ref) => ref.path), ['src/util/Widget.vue']);
});

// Re-review 2, R3, R4 and M1: the repository-wide unread set shared its cache
// with `from: '*'`, so claim order changed an answer; Storybook MDX and
// notebooks import packages; and a file: scope stopped counting a .js file
// no reader opened.
test('[6.100] uses-package is unproven over .mdx and notebook source and over a file: scope holding files no reader opens, and a repository-wide answer is the same in any claim order', () => {
  const node = (from, to, line) => ({ ...imports(from, to, line), adapter: 'imports' });
  const facts = [node('src/ui/main.js', 'package:vue', 1), node('src/db/client.js', 'package:pg', 1)];
  const scan = { facts, gaps: [], model: deriveFromGraph({ schemaVersion: 1, facts, gaps: [] }) };
  const files = ['src/ui/main.js', 'src/db/client.js', 'Root.vue', 'docs/Button.mdx', 'notebooks/explore.ipynb', '.storybook/main.js'];
  const repo = { id: 'repo', kind: 'uses-package', package: 'pinia' };
  const star = { id: 'star', kind: 'uses-package', package: 'pinia', from: '*' };
  const first = check([repo, star], scan, { files });
  const second = check([star, repo], scan, { files });
  const byId = (report) => Object.fromEntries(report.results.map((result) => [result.id, result]));
  assert.deepEqual(byId(first), byId(second), 'the same claims in either order answer alike');
  const repoAnswer = byId(first).repo;
  assert.equal(repoAnswer.outcome, 'unproven');
  assert.deepEqual(repoAnswer.blockedBy.map((ref) => ref.path), ['Root.vue', 'docs/Button.mdx', 'notebooks/explore.ipynb']);
  for (const name of ['@storybook/blocks', 'pandas']) {
    assert.equal(one({ kind: 'uses-package', package: name }, scan, { files }).outcome, 'unproven', name);
  }
  // A file: scope counts every file in it no reader opened, as imports does: a dot-path .js file too.
  const storybook = one({ kind: 'uses-package', package: '@storybook/react-vite', from: 'file:.storybook/**' }, scan, { files });
  assert.equal(storybook.outcome, 'unproven');
  assert.deepEqual(storybook.blockedBy.map((ref) => ref.path), ['.storybook/main.js']);
  // A shell script in a file: scope imports no package.
  const scripts = one({ kind: 'uses-package', package: 'pinia', from: 'file:scripts/**' }, scan, { files: [...files, 'scripts/release.sh'] });
  assert.equal(scripts.outcome, 'fail', scripts.reason);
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

// Review I3: agents name Python and Ruby packages by their distribution or gem
// name (pyyaml, activesupport), which the readers never record: they record
// what the code imports (yaml, active_support).
test('[6.100] uses-package answers unproven, not fail, for a Python or Ruby name the reader did not record, since a distribution or gem name is not what the code imports', () => {
  const read = (adapter) => (from, to, line) => ({ ...imports(from, to, line), adapter });
  const python = read('python');
  const ruby = read('ruby');
  const node = read('imports');
  const scan = syntheticScan({ extra: [
    python('svc/app.py', 'package:yaml', 1),
    python('svc/app.py', 'package:PIL', 2),
    ruby('web/app.rb', 'package:gem:active_support', 3),
  ] });
  const uses = (claim, over = scan) => one({ kind: 'uses-package', ...claim }, over);
  // As the code imports them, they pass.
  assert.equal(uses({ package: 'yaml' }).citations[0].cite, 'svc/app.py:1@' + rev);
  assert.equal(uses({ package: 'active_support' }).citations[0].cite, 'web/app.rb:3@' + rev);
  // As they are installed, they cannot be compared.
  for (const name of ['pyyaml', 'pillow', 'beautifulsoup4']) {
    const answer = uses({ package: name });
    assert.equal(answer.outcome, 'unproven', name);
    assert.match(answer.reason, /the python reader records import names/, name);
  }
  for (const name of ['activesupport', 'activerecord']) {
    const answer = uses({ package: name });
    assert.equal(answer.outcome, 'unproven', name);
    assert.match(answer.reason, /the ruby reader records/, name);
  }
  // Scoped to files neither reader read, a name is compared as written and can fail.
  const js = syntheticScan({ extra: [node('src/ui/view.js', 'package:react', 2), python('svc/app.py', 'package:yaml', 1)] });
  assert.equal(uses({ package: 'pyyaml', from: 'file:src/**' }, js).outcome, 'fail');
  assert.equal(uses({ package: 'left-pad' }, syntheticScan({ extra: [node('src/ui/view.js', 'package:react', 2)] })).outcome, 'fail');
});

// Review M10: `fmt` passed on Go's standard library `go:fmt`; the pass now
// says what the scan recorded, so a reader can tell which ecosystem matched.
test('[6.100] a uses-package pass names the specifier the scan recorded, so a match in another ecosystem shows', () => {
  const scan = syntheticScan({ extra: [{ ...imports('src/svc/main.go', 'package:go:fmt', 3), adapter: 'go' }] });
  const fmt = one({ kind: 'uses-package', package: 'fmt' }, scan);
  assert.equal(fmt.outcome, 'pass');
  assert.equal(fmt.citations[0].cite, 'src/svc/main.go:3@' + rev);
  assert.match(fmt.reason, /recorded as "go:fmt"/);
  assert.match(one({ kind: 'uses-package', package: 'lodash' }).reason, /recorded as "lodash\/fp"/);
});

// Review M8: a second YAML document replaced the first one's services, with no gap.
test('[6.100] a Compose file holding a second YAML document is a gap, so a service in either document is never a false fail', async () => {
  const twoDocuments = 'services:\n  web:\n    image: nginx\n---\nservices:\n  db:\n    image: postgres\n';
  const parsed = parseComposeSubset(twoDocuments, 'docker-compose.yml');
  assert.deepEqual(parsed.gaps.map((gap) => gap.reason.split(';')[0]), ['a second YAML document starts at line 4']);
  // A marker before the first document starts nothing new.
  assert.deepEqual(parseComposeSubset('---\nservices:\n  web:\n    image: nginx\n', 'c.yml').gaps, []);
  // Nor does one inside a block scalar: it is the scalar's text (re-review M-f).
  for (const indicator of ['|', '>', '|-', '>+']) {
    const scalar = `services:\n  web:\n    image: nginx\n    command: ${indicator}\n      echo start\n      ---\n      echo end\n  db:\n    image: postgres\n`;
    const read = parseComposeSubset(scalar, 'docker-compose.yml');
    assert.deepEqual(read.gaps, [], indicator);
    assert.deepEqual([...read.serviceLines.keys()], ['web', 'db'], indicator);
    assert.equal(read.tree.services.web.command, indicator.startsWith('|') ? 'echo start\n---\necho end' : 'echo start --- echo end');
  }
  // A top-level marker after a block scalar still starts a second document.
  const after = parseComposeSubset('services:\n  web:\n    command: |\n      echo\n---\nservices:\n  db:\n    image: postgres\n', 'c.yml');
  assert.deepEqual(after.gaps.map((gap) => gap.reason.split(';')[0]), ['a second YAML document starts at line 5']);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-claims-documents-'));
  let result;
  try {
    fs.writeFileSync(path.join(dir, 'docker-compose.yml'), twoDocuments);
    result = await composeAdapter.scan({ repoRoot: dir, revision: rev });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
  const scan = syntheticScan({ extra: result.facts.map((fact) => ({ ...fact, revision: rev, adapter: 'compose' })),
    gaps: result.gaps.map((gap) => ({ ...gap, adapter: 'compose' })) });
  for (const service of ['web', 'db', 'cache']) {
    const answer = one({ kind: 'service-exists', service }, scan, { files: ['docker-compose.yml'] });
    assert.notEqual(answer.outcome, 'fail', service);
  }
});

// Review M9: a Compose gap sits in a file no component owns, so it never
// counted for a claim between Compose services.
test('[6.100] a claim between Compose services is held back by a gap in a Compose file, though no component owns that file', async () => {
  const included = 'include:\n  - infra/db.yaml\nservices:\n  web:\n    image: nginx\n';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-claims-services-'));
  let result;
  try {
    fs.writeFileSync(path.join(dir, 'docker-compose.yml'), included);
    result = await composeAdapter.scan({ repoRoot: dir, revision: rev });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
  const facts = result.facts.map((fact) => ({ ...fact, revision: rev, adapter: 'compose' }));
  const withServices = (gaps) => {
    const scan = syntheticScan({ extra: facts, gaps });
    return { ...scan, model: { ...scan.model, components: [...scan.model.components,
      { id: 'web', kind: 'service', labels: ['web'] }, { id: 'db', kind: 'service', labels: ['db'] }] } };
  };
  const gapped = withServices(result.gaps.map((gap) => ({ ...gap, adapter: 'compose' })));
  for (const kind of ['depends-on', 'no-path', 'path-exists']) {
    const answer = one({ kind, from: 'web', to: 'db' }, gapped);
    assert.equal(answer.outcome, 'unproven', kind);
    assert.deepEqual(answer.blockedBy.map((ref) => ref.cite), ['docker-compose.yml:1@' + rev], kind);
  }
  const clean = withServices([]);
  assert.equal(one({ kind: 'depends-on', from: 'web', to: 'db' }, clean).outcome, 'fail');
  assert.equal(one({ kind: 'no-path', from: 'web', to: 'db' }, clean).outcome, 'pass');
  // Between code modules a Compose gap says nothing.
  assert.equal(one({ kind: 'no-path', from: 'src/util', to: 'src/ui' }, gapped).outcome, 'pass');
});

// ---------------------------------------------------------------------------
// Row 6.101: `mirofy claims` and the MCP tool `check_claims`.

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../core/bin/mirofy.mjs');

/** A scratch directory holding the fixture's model and graph as the CLI reads them. */
function scanDirectory(scan = syntheticScan()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-claims-cli-'));
  fs.mkdirSync(path.join(dir, 'scan'));
  fs.writeFileSync(path.join(dir, 'scan/model.json'), JSON.stringify(scan.model));
  fs.writeFileSync(path.join(dir, 'scan/evidence-graph.json'), JSON.stringify({ schemaVersion: 1, facts: scan.facts, gaps: scan.gaps }));
  return dir;
}

/** Run `mirofy claims` in a scan directory; `input` is stdin. */
function runClaims(dir, args, input = '') {
  const ran = spawnSync(process.execPath, [cli, 'claims', ...args], { cwd: dir, encoding: 'utf8', input });
  return { status: ran.status, stdout: ran.stdout, stderr: ran.stderr };
}

const writeClaims = (dir, name, claims) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, typeof claims === 'string' ? claims : JSON.stringify(claims));
  return file;
};

const PASSING = { kind: 'imports', from: 'src/app', to: 'src/lib' };
const FAILING = { kind: 'imports', from: 'src/ui', to: 'src/util' };
const CALLS = { kind: 'calls', from: 'api', to: 'store' };

test('[6.101] mirofy claims reads a file or stdin, prints each outcome with its citations, and exits 0 without --ci', () => {
  const dir = scanDirectory();
  try {
    const claims = [PASSING, FAILING, CALLS];
    const file = writeClaims(dir, 'claims.json', claims);
    const ran = runClaims(dir, [file]);
    assert.equal(ran.status, 0, ran.stderr);
    assert.match(ran.stdout, /\[pass\] imports:src\/app->src\/lib/);
    assert.ok(ran.stdout.includes('src/app/main.js:1@'), 'the import line is cited at its revision');
    assert.match(ran.stdout, /\[FAIL\] imports:src\/ui->src\/util/);
    assert.match(ran.stdout, /\[UNPROVEN\] calls:/);
    assert.match(ran.stdout, /1 passed, 1 failed, 1 unproven of 3/);
    assert.ok(ran.stdout.includes(CLAIMS_UNPROVEN_LINE), 'an unproven claim is followed by the line saying it is not true');

    const piped = runClaims(dir, ['-'], JSON.stringify({ schemaVersion: 1, claims }));
    assert.equal(piped.status, 0, piped.stderr);
    assert.equal(piped.stdout, ran.stdout);
    // Nothing unproven, nothing said about it.
    const clean = runClaims(dir, [writeClaims(dir, 'clean.json', [PASSING])]);
    assert.ok(!clean.stdout.includes(CLAIMS_UNPROVEN_LINE));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('[6.101] --ci exits 1 on a failed claim and on an unproven one unless --allow-unproven, and 2 on claims it cannot read', () => {
  const dir = scanDirectory();
  try {
    const at = (name, claims) => writeClaims(dir, name, claims);
    assert.equal(runClaims(dir, [at('pass.json', [PASSING]), '--ci']).status, 0);
    assert.equal(runClaims(dir, [at('fail.json', [PASSING, FAILING]), '--ci']).status, 1);
    const calls = at('calls.json', [CALLS]);
    assert.equal(runClaims(dir, [calls, '--ci']).status, 1);
    assert.equal(runClaims(dir, [calls, '--ci', '--allow-unproven']).status, 0);
    // A failure is not forgiven by --allow-unproven.
    assert.equal(runClaims(dir, [at('both.json', [FAILING, CALLS]), '--ci', '--allow-unproven']).status, 1);

    /** @type {Array<[string[], RegExp]>} */
    const refusals = [
      [[at('bad.json', '{ not json')], /^claims: could not read the claims at /],
      [[at('kind.json', [{ kind: 'teleports' }])], /^claims: .*kind/],
      [[at('ghost.json', [{ kind: 'imports', from: 'src/nope', to: 'src/lib' }]), '--ci'], /^claims: claims\[0\] .*src\/nope/],
      [[], /^claims: name a claims file, or - to read one from stdin\./],
      [[at('ok.json', [PASSING]), '--nonsense'], /^claims: unknown flag --nonsense/],
      [[at('ok.json', [PASSING]), '--model', path.join(dir, 'missing.json')], /^claims: no system model at /],
    ];
    for (const [args, message] of refusals) {
      const ran = runClaims(dir, args);
      assert.equal(ran.status, 2, `${JSON.stringify(args)}: ${ran.stdout}${ran.stderr}`);
      assert.match(ran.stderr, message);
      assert.equal(ran.stdout, '');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

// Review M5: a rule file holding JSON `null` crashed with a TypeError, which
// --ci read as "claims failed".
test('[6.101] a rule file that is not a JSON object is refused with exit 2 naming it, never a crash', () => {
  const dir = scanDirectory();
  try {
    const claims = writeClaims(dir, 'claims.json', [PASSING]);
    for (const content of ['null', '7', '"rules"']) {
      fs.writeFileSync(path.join(dir, 'architecture-rules.json'), content);
      const ran = runClaims(dir, [claims, '--ci']);
      assert.equal(ran.status, 2, `${content}: ${ran.stderr}`);
      assert.match(ran.stderr, /^claims: the rule file at .*architecture-rules\.json is not a JSON object or array/);
      assert.doesNotMatch(ran.stderr, /TypeError/);
    }
    // A bare array of rules is a rule file with no acknowledged gaps.
    fs.writeFileSync(path.join(dir, 'architecture-rules.json'), '[]');
    assert.equal(runClaims(dir, [claims, '--ci']).status, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('[6.101] --format json and markdown carry the same results, and hostile strings stay inert', () => {
  const dir = scanDirectory();
  try {
    const hostile = '<img src=x onerror=alert(1)>`|@org/team';
    const claims = [{ ...PASSING, id: hostile }, FAILING, CALLS];
    const file = writeClaims(dir, 'claims.json', claims);

    const scan = syntheticScan();
    const expected = checkClaims({ claims, model: scan.model, facts: scan.facts, gaps: scan.gaps, revision: rev });
    const json = runClaims(dir, [file, '--format', 'json']);
    assert.equal(json.status, 0, json.stderr);
    assert.deepEqual(JSON.parse(json.stdout), expected);
    assert.deepEqual(JSON.parse(runClaims(dir, [file, '--json']).stdout), expected);

    const markdown = runClaims(dir, [file, '--format', 'markdown']);
    assert.equal(markdown.status, 0, markdown.stderr);
    assert.ok(!markdown.stdout.includes('<img'), 'no raw HTML from a claim id');
    assert.ok(markdown.stdout.includes('&lt;img'));
    assert.ok(markdown.stdout.includes('@\u200Dorg'), 'a mention is broken');
    assert.ok(!markdown.stdout.includes('@org/team'));
    const row = markdown.stdout.split('\n').find((line) => line.includes('&lt;img'));
    assert.ok(row.includes('\\|@'), 'the pipe in the id is escaped inside the table cell');
    assert.equal(row.split(/(?<!\\)\|/).length, 6, 'the row still has its four cells');
    for (const result of expected.results) {
      assert.ok(markdown.stdout.includes(result.outcome === 'pass' ? '✓ pass' : result.outcome === 'fail' ? '✗ FAIL' : '? UNPROVEN'));
    }
    assert.match(markdown.stdout, /1 passed, 1 failed, 1 unproven of 3/);

    const plain = runClaims(dir, [file]);
    assert.ok(plain.stdout.includes(JSON.stringify(hostile)), 'text prints the id JSON-quoted');
    assert.ok(!plain.stdout.includes(`] ${hostile}`));

    // Control characters and unknown fields never reach an output.
    const control = runClaims(dir, [writeClaims(dir, 'c.json', [{ ...PASSING, id: 'a\u001b[31mb' }])]);
    assert.equal(control.status, 2);
    const proto = runClaims(dir, [writeClaims(dir, 'p.json', '[{"kind":"imports","from":"src/app","to":"src/lib","__proto__":{"x":1}}]')]);
    assert.equal(proto.status, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

/** A tools/call against a session holding the fixture. */
function mcpCall(args, scan = syntheticScan(), extra = {}) {
  const context = {
    model: scan.model, graph: { schemaVersion: 1, facts: scan.facts, gaps: scan.gaps }, acknowledgedGaps: [], ...extra,
  };
  return handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'check_claims', arguments: args } }, context).result;
}

test('[6.101] check_claims over MCP answers from the session model with the unproven line in the text, and refuses an unknown component', () => {
  const scan = syntheticScan();
  const tool = TOOLS.find((entry) => entry.name === 'check_claims');
  assert.ok(tool, 'check_claims is advertised');
  assert.equal(tool.inputSchema.additionalProperties, false);
  assert.equal(tool.inputSchema.properties.claims.maxItems, MAX_CLAIMS);
  assert.equal(tool.inputSchema.properties.claims.minItems, 1);
  assert.deepEqual(tool.inputSchema.required, ['claims']);
  assert.match(tool.description, /unproven/i);
  assert.match(tool.description, /calls/);
  // A fail or an unproven answer carries no citation, so the tool does not say every answer is cited.
  assert.doesNotMatch(tool.description, /every answer cited/);
  assert.match(tool.description, /every pass cited/);

  const claims = [PASSING, FAILING, CALLS];
  const answer = mcpCall({ claims }, scan);
  assert.equal(answer.isError, false);
  assert.match(answer.content[0].text, /\[UNPROVEN\]/);
  assert.ok(answer.content[0].text.includes(CLAIMS_UNPROVEN_LINE));
  const expected = checkClaims({ claims, model: scan.model, facts: scan.facts, gaps: scan.gaps, revision: rev });
  assert.deepEqual(JSON.parse(answer.content[1].text), expected);
  // Unproven is never tolerated here.
  assert.equal(JSON.parse(answer.content[1].text).allowUnproven, false);

  const refused = (args, pattern) => {
    const out = mcpCall(args, scan);
    assert.equal(out.isError, true, JSON.stringify(args).slice(0, 80));
    if (pattern) assert.match(out.content[0].text, pattern);
  };
  refused({ claims: [{ kind: 'imports', from: 'src/nope', to: 'src/lib' }] }, /claims\[0\].*src\/nope/);
  refused({ claims: Array.from({ length: MAX_CLAIMS + 1 }, () => ({ kind: 'calls', from: 'a', to: 'b' })) }, /200/);
  refused({}, /claims/);
  refused({ claims: [] }, /claims/);
  refused({ claims: [PASSING], command: 'rm -rf /' }, /command not accepted/);
  refused({ claims: [PASSING], prove: 'npm test' }, /prove not accepted/);
  // No scan, no answer: a session without a graph cannot tell a missing import from an unread one.
  const bare = handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'check_claims', arguments: { claims } } },
    { model: scan.model, graph: null }).result;
  assert.equal(bare.isError, true);
});

test('[6.101] an agent-sent glob in a claim is bounded: 512 characters at most, matched without backtracking', () => {
  const long = mcpCall({ claims: [{ kind: 'imports', from: `file:${'a'.repeat(513)}`, to: '*' }] });
  assert.equal(long.isError, true);
  assert.match(long.content[0].text, /at most 512/);

  const deep = `src/${'aaaaaaaaaa/'.repeat(30)}`;
  const scan = syntheticScan({ extra: [imports(`${deep}x.js`, `${deep}y.js`, 1), imports(`${deep}y.js`, 'src/lib/math.js', 2)] });
  for (const glob of ['*a'.repeat(200), `**/${'a*'.repeat(100)}x.js`, `**/${'*a'.repeat(15)}*b`]) {
    const started = performance.now();
    const answer = mcpCall({ claims: [{ kind: 'imports', from: `file:${glob}`, to: '*' }] }, scan);
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 2000, `a ${glob.length}-character glob took ${Math.round(elapsed)} ms`);
    // Nothing in the tree ends so: a claim about nothing is the error, answered at once, never a hang.
    assert.equal(answer.isError, true);
    assert.match(answer.content[0].text, /^claims: claims\[0\]/);
  }
});
