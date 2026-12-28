// Rows 6.113 and 6.114: the Mermaid blocks of a file, with their lines, the
// boxes of a diagram matched to the components of a model, and each arrow
// judged through the claims engine.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { diagramKind, mermaidBlocks } from '../../explain/src/verify-source.mjs';
import { matchBoxes, normaliseName, readMapping, VerifyError } from '../../explain/src/verify-match.mjs';
import {
  DEFAULT_DEPTH, DISPLAY_KEYWORDS, NOT_AN_ARROW, NOT_CHECKABLE, OUTSIDE, VERIFY_CLAIM, verifyDiagram, verifyStatus,
} from '../../explain/src/verify.mjs';
import { MAX_CLAIM_TEXT, MAX_CLAIMS, MAX_HOPS } from '../../explain/src/claims.mjs';
import { readRevisionSide } from '../../explain/src/impact-repo.mjs';
import { ARCHITECTURE_MD, makeVerifyFixture, MAPPING, SYNTHETIC_MODEL } from './helpers/verify-fixture.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-verify-test-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const summary = (read) => read.blocks.map((b) => [b.index, b.fenceLine, b.startLine, b.text.split('\n')[0]]);

test('[6.113] every mermaid block of a Markdown file is found with its starting line, front matter and list indentation kept out, CRLF read', () => {
  const read = mermaidBlocks(ARCHITECTURE_MD, { markdown: true });
  assert.deepEqual(summary(read), [[0, 5, 6, 'flowchart LR'], [1, 18, 19, 'sequenceDiagram']]);
  assert.deepEqual(read.gaps, []);
  assert.equal(read.blocks[0].text.split('\n').length, 10);

  const tilde = mermaidBlocks('~~~Mermaid\nflowchart TD\na-->b\n~~~~\nafter\n', { markdown: true });
  assert.deepEqual(summary(tilde), [[0, 1, 2, 'flowchart TD']]);
  assert.deepEqual(tilde.gaps, []);

  const listed = mermaidBlocks('- item\n\n  ```mermaid\n  flowchart TD\n    a-->b\n  ```\n', { markdown: true });
  assert.equal(listed.blocks[0].text, 'flowchart TD\n  a-->b');
  assert.equal(listed.blocks[0].startLine, 4);

  assert.deepEqual(mermaidBlocks('```js\nconst a = 1;\n```\n', { markdown: true }).blocks, []);
  assert.deepEqual(mermaidBlocks('```js\n```mermaid\nflowchart TD\n```\n', { markdown: true }).blocks, []);
  assert.deepEqual(mermaidBlocks('    ```mermaid\n    flowchart TD\n    ```\n', { markdown: true }).blocks, []);

  const front = mermaidBlocks('```mermaid\n---\ntitle: Shop\n---\nflowchart TD\na-->b\n```\n', { markdown: true });
  assert.equal(front.blocks[0].text, '\n\n\nflowchart TD\na-->b');

  const crlf = mermaidBlocks(ARCHITECTURE_MD.replaceAll('\n', '\r\n'), { markdown: true });
  assert.deepEqual(crlf, read);
});

test('[6.113] an unclosed fence is read to the end of the file and said, a .mmd file is one block from line 1, and other files are refused', () => {
  const open = mermaidBlocks('x\n```mermaid\nflowchart TD\na-->b\n', { markdown: true });
  assert.equal(open.blocks.length, 1);
  assert.equal(open.blocks[0].text, 'flowchart TD\na-->b');
  assert.deepEqual(open.gaps, [{ line: 2, reason: 'the mermaid block opened at line 2 is never closed; it was read to the end of the file' }]);

  assert.deepEqual(mermaidBlocks('flowchart TD\na-->b', { markdown: false }).blocks,
    [{ index: 0, startLine: 1, fenceLine: null, text: 'flowchart TD\na-->b' }]);
  assert.equal(diagramKind('docs/a.MD'), 'markdown');
  assert.equal(diagramKind('a.mdx'), 'markdown');
  assert.equal(diagramKind('a.mermaid'), 'mermaid');
  assert.equal(diagramKind('a.mmd'), 'mermaid');
  assert.throws(() => diagramKind('notes.txt'), (e) => e instanceof VerifyError && e.name === 'VerifyError'
    && /verify: notes\.txt is not a Markdown or Mermaid file/.test(e.message));
});

test('[6.113] a large Markdown file is read in linear time', () => {
  const many = `${'text\n'.repeat(100000)}\`\`\`mermaid\nflowchart TD\na-->b\n\`\`\`\n${'```js\nx\n```\n'.repeat(30000)}`;
  let started = Date.now();
  assert.equal(mermaidBlocks(many, { markdown: true }).blocks.length, 1);
  assert.ok(Date.now() - started < 2000, 'many lines');

  started = Date.now();
  const long = `\`\`\`mermaid\n${' '.repeat(200000)}x\n\`\`\`\n${'`'.repeat(200000)}\n${'~ '.repeat(100000)}\n`;
  assert.equal(mermaidBlocks(long, { markdown: true }).blocks.length, 1);
  assert.ok(Date.now() - started < 2000, 'long lines');

  started = Date.now();
  assert.equal(typeof normaliseName(' _'.repeat(100000) + 'Stores'), 'string');
  assert.ok(Date.now() - started < 2000, 'normalise');
});

const match = (box, mapping = null) => matchBoxes([box], SYNTHETIC_MODEL, mapping).get(box.id);

test('[6.113] boxes match by the mapping file first, then exact id, then normalised name, then path segment', () => {
  assert.equal(normaliseName('Stores'), 'store');
  assert.equal(normaliseName('@shop/Web_App'), 'webapp');
  assert.equal(normaliseName('Bus'), 'bus');

  assert.deepEqual(match({ id: 'api', label: 'API' }), { status: 'matched', component: 'src/api', rule: 'name', candidates: [] });
  assert.deepEqual(match({ id: 'store', label: 'Stores' }), { status: 'matched', component: 'src/store', rule: 'name', candidates: [] });
  assert.deepEqual(match({ id: 'x', label: 'src/api' }), { status: 'matched', component: 'src/api', rule: 'id', candidates: [] });
  assert.deepEqual(match({ id: 'billingSvc', label: 'Billing Svc' }), { status: 'matched', component: '@shop/billing', rule: 'path', candidates: [] });
  assert.deepEqual(match({ id: 'scripts', label: 'scripts' }), { status: 'matched', component: 'scripts/util', rule: 'path', candidates: [] });
  assert.deepEqual(match({ id: 'React', label: 'React' }), { status: 'matched', component: 'node:react', rule: 'name', candidates: [] });

  const mapping = readMapping({ schemaVersion: 1, boxes: { API: 'src/web', Browser: null } }, { model: SYNTHETIC_MODEL });
  assert.deepEqual(match({ id: 'api', label: 'API' }, mapping), { status: 'matched', component: 'src/web', rule: 'mapping', candidates: [] });
  assert.deepEqual(match({ id: 'Browser', label: 'Browser' }, mapping), { status: 'outside', component: null, rule: 'mapping', candidates: [] });
  const byId = readMapping({ boxes: { api: 'src/store', API: 'src/web' } }, { model: SYNTHETIC_MODEL });
  assert.equal(match({ id: 'api', label: 'API' }, byId).component, 'src/store');
});

test('[6.113] a box several components match by one rule is ambiguous with every candidate, and a box nothing matches is unmatched', () => {
  assert.deepEqual(match({ id: 'util', label: 'util' }),
    { status: 'ambiguous', component: null, rule: 'name', candidates: ['scripts/util', 'src/util'] });
  assert.deepEqual(match({ id: 'src', label: 'src' }),
    { status: 'ambiguous', component: null, rule: 'path', candidates: ['src/api', 'src/store', 'src/util', 'src/web'] });
  assert.deepEqual(match({ id: 'Browser', label: 'Browser' }), { status: 'unmatched', component: null, rule: null, candidates: [] });
  assert.deepEqual(match({ id: '', label: '' }), { status: 'unmatched', component: null, rule: null, candidates: [] });
  assert.deepEqual(match({ id: 'web', label: 'API' }),
    { status: 'ambiguous', component: null, rule: 'name', candidates: ['src/api', 'src/web'] });
});

test('[6.113] the mapping file is checked: unknown fields, another schema version, a value that is not a component id or null, and a component that does not exist are refused by name', () => {
  const read = (document, extra = {}) => readMapping(document, { model: SYNTHETIC_MODEL, ...extra });
  const refused = (document, pattern, extra) => assert.throws(() => read(document, extra),
    (e) => e instanceof VerifyError && e.name === 'VerifyError' && e.message.startsWith('verify: ') && pattern.test(e.message), String(pattern));
  refused({ schemaVersion: 1, boxes: { x: 'src/nope' } }, /verify: mirofy-verify\.json: "x" maps to "src\/nope", which matches no component in the model/);
  refused({ boxes: { x: 3 } }, /"x" maps to a component id or null/);
  refused({ boxes: {}, extra: 1 }, /unknown field "extra"/);
  refused({ schemaVersion: 2, boxes: {} }, /schemaVersion 2 is not supported/);
  refused([], /is an object with "boxes"/);
  refused('x', /is an object with "boxes"/);
  refused({ schemaVersion: 1 }, /is an object with "boxes"/);
  refused({ boxes: { x: 3 } }, /conf\/map\.json/, { path: 'conf/map.json' });

  const ok = read({ schemaVersion: 1, boxes: { b: 'src/web', a: null } });
  assert.deepEqual([...ok], [['a', null], ['b', 'src/web']]);
});

// Row 6.114: each arrow judged through the claims engine.

let built = null;
/** The fixture repository and its two scans, built once for the file. */
function fixture() {
  built ??= (async () => {
    const { dir, refs } = makeVerifyFixture(tmp);
    const main = (await readRevisionSide(dir, refs.main)).side;
    const gapped = (await readRevisionSide(dir, refs.gapped)).side;
    return { dir, refs, main, gapped };
  })();
  return built;
}

const inputOf = (side, commit) => ({ model: side.model, facts: side.facts, gaps: side.scanGaps, files: side.files,
  analysed: side.analysed, revision: side.state.label, commit, source: 'docs/architecture.md', markdown: true });

/** The default diagram over main, with `extra` over the input. */
async function verified(extra = {}) {
  const { refs, main } = await fixture();
  return verifyDiagram({ ...inputOf(main, refs.main), text: ARCHITECTURE_MD, ...extra });
}

const arrowAt = (report, line) => report.blocks.flatMap((block) => block.arrows).find((arrow) => arrow.line === line);
const notJudgedAt = (report, line) => report.blocks.flatMap((block) => block.notJudged).find((entry) => entry.line === line);
const cites = (list) => list.map((entry) => entry.cite);

/** A Markdown file holding one mermaid block of the given flowchart lines, starting at file line 2. */
const oneBlock = (...rows) => ['```mermaid', 'flowchart LR', ...rows, '```', ''].join('\n');

test('[6.114] an arrow is proven by a dependency path within --depth hops, with the chain and one citation per hop, and a longer path is indirect, never contradicted', async () => {
  const { refs } = await fixture();
  assert.equal(MAX_HOPS, 64);
  assert.equal(DEFAULT_DEPTH, 1);
  const report = await verified();
  assert.equal(report.depth, 1);
  const seven = arrowAt(report, 7);
  assert.equal(seven.verdict, 'proven');
  assert.equal(seven.reason, 'path');
  assert.deepEqual(seven.chain, ['src/web', 'src/api']);
  assert.equal(seven.hops, 1);
  assert.equal(seven.citations[0].cite, `src/web/app.js:1@${refs.main}`);
  assert.equal(seven.cite, 'docs/architecture.md:7');
  assert.equal(seven.edge, 0);
  assert.deepEqual([seven.from, seven.to, seven.link, seven.label], ['web', 'api', '-->', null]);
  assert.equal(seven.reversed, null);
  assert.deepEqual(seven.blockedBy, []);

  const eight = arrowAt(report, 8);
  assert.equal(eight.verdict, 'proven');
  assert.deepEqual(cites(eight.citations), [`src/api/routes.js:1@${refs.main}`]);

  const ten = arrowAt(report, 10);
  assert.equal(ten.verdict, 'unproven');
  assert.equal(ten.reason, 'indirect');
  assert.equal(ten.hops, 2);
  assert.deepEqual(ten.chain, ['src/web', 'src/api', 'src/store']);
  assert.match(ten.detail, /the shortest path takes 2 hops, over --depth 1/);
  assert.deepEqual(cites(ten.citations), [`src/web/app.js:1@${refs.main}`, `src/api/routes.js:1@${refs.main}`]);

  const deeper = await verified({ depth: 2 });
  assert.equal(deeper.depth, 2);
  const tenDeep = arrowAt(deeper, 10);
  assert.equal(tenDeep.verdict, 'proven');
  assert.deepEqual(tenDeep.chain, ['src/web', 'src/api', 'src/store']);
  assert.equal(tenDeep.citations.length, 2);
  assert.equal(tenDeep.hops, 2);

  // Over the gapped revision the bounded claim is blocked: the longer path is
  // still indirect, and the unread file that could hide a shorter one is said.
  const { gapped } = await fixture();
  const gappedTen = arrowAt(verifyDiagram({ ...inputOf(gapped, refs.gapped), text: ARCHITECTURE_MD }), 10);
  assert.equal(gappedTen.verdict, 'unproven');
  assert.equal(gappedTen.reason, 'indirect');
  assert.equal(gappedTen.hops, 2);
  assert.deepEqual(gappedTen.blockedBy.map((gap) => gap.path), ['src/web/lazy.js']);
  assert.match(gappedTen.detail, /the shortest known path takes 2 hops, over --depth 1: .*; 1 unread file\(s\) could hide a path within --depth: src\/web\/lazy\.js/);

  for (const depth of [0, 65, 1.5, '2', null, Number.NaN]) {
    await assert.rejects(verified({ depth }), (e) => e instanceof VerifyError
      && /^verify: --depth is a whole number from 1 to 64/.test(e.message), String(depth));
  }
  assert.equal(arrowAt(await verified({ depth: 64 }), 10).verdict, 'proven');
});

test('[6.114] an arrow is contradicted only with both ends matched, no path at any length and nothing unread in reach, and one drawn backwards names the reverse path', async () => {
  const { refs, gapped } = await fixture();
  const nine = arrowAt(await verified(), 9);
  assert.equal(nine.verdict, 'contradicted');
  assert.equal(nine.reason, 'no-path');
  assert.deepEqual(nine.chain, null);
  assert.deepEqual(nine.reversed.chain, ['src/api', 'src/store']);
  assert.equal(nine.reversed.citations[0].cite, `src/api/routes.js:1@${refs.main}`);
  assert.equal('restsOnAcknowledgements' in nine, false);

  const overGapped = verifyDiagram({ ...inputOf(gapped, refs.gapped), text: ARCHITECTURE_MD });
  const blocked = arrowAt(overGapped, 9);
  assert.equal(blocked.verdict, 'unproven');
  assert.equal(blocked.reason, 'blocked');
  assert.equal(blocked.blockedBy[0].path, 'src/web/lazy.js');
  assert.equal(blocked.reversed, null);
  assert.equal(arrowAt(overGapped, 7).verdict, 'proven');
  assert.notEqual(overGapped.status, 'contradicted');

  const acknowledgements = [{ path: 'src/web/lazy.js', reasonContains: 'computed import specifier',
    because: 'lazy.js only loads page modules by name, never a layer' }];
  const acknowledged = verifyDiagram({ ...inputOf(gapped, refs.gapped), text: ARCHITECTURE_MD, acknowledgements });
  const resting = arrowAt(acknowledged, 9);
  assert.equal(resting.verdict, 'contradicted');
  assert.equal(resting.restsOnAcknowledgements, 1);
  assert.deepEqual(resting.reversed.chain, ['src/api', 'src/store']);

  // 238 arrows, 476 claims before the reverse pass: more than one claim set holds.
  const n = 120;
  const model = {
    components: Array.from({ length: n }, (_, i) => ({ id: `c${i}`, kind: 'module', labels: [`c${i}`] })),
    relationships: Array.from({ length: n - 1 }, (_, i) => ({ from: `c${i}`, to: `c${i + 1}` })),
  };
  const rows = [];
  for (let i = 0; i < n - 1; i += 1) rows.push(`c${i} --> c${i + 1}`, `c${i + 1} --> c${i}`);
  assert.ok(rows.length * 2 > MAX_CLAIMS);
  const started = Date.now();
  const large = verifyDiagram({ text: ['flowchart TD', ...rows].join('\n'), source: 'chain.mmd', markdown: false,
    model, facts: [], gaps: [] });
  const elapsed = Date.now() - started;
  assert.equal(large.blocks[0].arrows.length, 238);
  assert.equal(large.counts.proven, 119);
  assert.equal(large.counts.contradicted, 119);
  assert.equal(large.counts.unproven, 0);
  assert.ok(large.blocks[0].arrows.filter((a) => a.verdict === 'contradicted').every((a) => a.reversed.chain.length === 2));
  assert.ok(elapsed < 5000, `238 arrows over 120 components took ${elapsed} ms`);

  // A few hundred components and 300 arrows, the chain far longer than --depth.
  const wide = 400;
  const wideModel = {
    components: Array.from({ length: wide }, (_, i) => ({ id: `m${i}`, kind: 'module', labels: [`m${i}`] })),
    relationships: Array.from({ length: wide - 1 }, (_, i) => ({ from: `m${i}`, to: `m${i + 1}` })),
  };
  const wideRows = Array.from({ length: 300 }, (_, i) => (i % 2 === 0 ? `m${i} --> m${wide - 1 - i}` : `m${wide - 1 - i} --> m${i}`));
  const wideStarted = Date.now();
  const wideReport = verifyDiagram({ text: ['flowchart TD', ...wideRows].join('\n'), source: 'wide.mmd', markdown: false,
    model: wideModel, facts: [], gaps: [], depth: 3 });
  const wideElapsed = Date.now() - wideStarted;
  assert.equal(wideReport.counts.unproven + wideReport.counts.contradicted + wideReport.counts.proven, 300);
  assert.equal(wideReport.counts.contradicted, 150);
  assert.ok(wideElapsed < 5000, `300 arrows over 400 components took ${wideElapsed} ms`);
});

test('[6.114] unmatched, ambiguous and same-component ends are unproven with their candidates, and undirected, bidirectional and outside links are listed, never judged', async () => {
  const report = await verified();
  const twelve = arrowAt(report, 12);
  assert.equal(twelve.verdict, 'unproven');
  assert.equal(twelve.reason, 'unmatched');
  assert.match(twelve.detail, /Browser/);
  assert.equal(twelve.candidates, null);

  const thirteen = arrowAt(report, 13);
  assert.equal(thirteen.verdict, 'unproven');
  assert.equal(thirteen.reason, 'ambiguous');
  assert.deepEqual(thirteen.candidates, { from: ['scripts/util', 'src/util'], to: [] });
  assert.match(thirteen.detail, /scripts\/util/);

  assert.deepEqual(report.blocks[0].notJudged, [{ edge: 4, from: 'api', to: 'util', label: null, line: 11,
    cite: 'docs/architecture.md:11', link: '-.-', reason: NOT_AN_ARROW }]);
  assert.equal(arrowAt(report, 11), undefined);

  const { refs, main } = await fixture();
  const input = { ...inputOf(main, refs.main), source: 'd.mmd', markdown: false };
  const both = verifyDiagram({ ...input, text: 'flowchart TD\na[API] <--> b[Stores]' });
  assert.equal(both.blocks[0].notJudged.length, 1);
  assert.equal(both.blocks[0].notJudged[0].reason, NOT_AN_ARROW);
  assert.equal(both.blocks[0].notJudged[0].link, '<-->');
  assert.equal(both.blocks[0].arrows.length, 0);
  assert.equal(both.status, 'unproven');

  const same = verifyDiagram({ ...input, text: 'flowchart TD\nx[API] --> y[api]' }).blocks[0].arrows[0];
  assert.equal(same.verdict, 'unproven');
  assert.equal(same.reason, 'same-component');
  assert.match(same.detail, /src\/api/);

  // One end unmatched, the other ambiguous: unmatched, with the ambiguous end's candidates.
  const mixed = verifyDiagram({ ...input, text: 'flowchart TD\nBrowser((Browser)) --> util' }).blocks[0].arrows[0];
  assert.equal(mixed.reason, 'unmatched');
  assert.deepEqual(mixed.candidates, { from: [], to: ['scripts/util', 'src/util'] });
  assert.match(mixed.detail, /"Browser" matches no component.*Also, the box "util" matches 2 components \(scripts\/util, src\/util\)/);

  // A component id a claim would read as a selector, or refuse, is never sent as one.
  const long = `x${'y'.repeat(MAX_CLAIM_TEXT)}`;
  const selectorModel = {
    components: [
      { id: 'label:ui', kind: 'module', labels: ['ui'] }, { id: 'uiapp', kind: 'module', labels: ['ui-app'] },
      { id: 'src/api', kind: 'module', labels: ['api'] }, { id: '*', kind: 'module', labels: ['all'] },
      { id: long, kind: 'module', labels: ['long'] }, { id: 'bad\u0001id', kind: 'module', labels: ['bad'] },
    ],
    relationships: [{ from: 'uiapp', to: 'src/api' }],
  };
  const selectors = verifyDiagram({ text: ['flowchart TD', 'x[label:ui] --> y[src/api]', 's[*] --> y', 'z --> y', 'w --> y', 'u[ui-app] --> y'].join('\n'),
    source: 's.mmd', markdown: false, model: selectorModel, facts: [], gaps: [],
    mapping: { schemaVersion: 1, boxes: { z: long, w: 'bad\u0001id' } } });
  assert.deepEqual(selectors.blocks[0].arrows.map((a) => [a.line, a.verdict, a.reason]), [
    [2, 'unproven', 'unselectable'], [3, 'unproven', 'unselectable'], [4, 'unproven', 'unselectable'],
    [5, 'unproven', 'unselectable'], [6, 'proven', 'path'],
  ]);
  assert.match(selectors.blocks[0].arrows[0].detail, /the component id "label:ui" cannot be named in a claim/);

  const mapped = await verified({ mapping: MAPPING });
  assert.equal(mapped.mapping, 'mirofy-verify.json');
  assert.equal(report.mapping, null);
  const thirteenMapped = arrowAt(mapped, 13);
  assert.equal(thirteenMapped.verdict, 'contradicted');
  assert.deepEqual(thirteenMapped.reversed.chain, ['src/store', 'src/util']);
  assert.equal(arrowAt(mapped, 12), undefined);
  assert.equal(notJudgedAt(mapped, 12).reason, OUTSIDE);
  assert.equal(OUTSIDE, 'outside the code');
  assert.equal(mapped.counts.notJudged, 2);

  // The mapping is read through readMapping: a stale one is refused by key.
  await assert.rejects(verified({ mapping: { boxes: { util: 'src/nope' } }, mappingPath: 'conf/map.json' }),
    (e) => e instanceof VerifyError && /conf\/map\.json: "util" maps to "src\/nope"/.test(e.message));
});

test('[6.114] real dependencies between drawn boxes that the diagram leaves out are listed with their citations', async () => {
  const { refs } = await fixture();
  const report = await verified();
  assert.deepEqual(report.blocks[0].omitted, []);
  assert.equal(report.counts.omitted, 0);

  const mapped = await verified({ mapping: MAPPING });
  const omitted = mapped.blocks[0].omitted.map((entry) => ({ ...entry, citations: cites(entry.citations) }));
  assert.deepEqual(omitted, [
    { from: 'api', to: 'util', fromComponent: 'src/api', toComponent: 'src/util', citations: [`src/api/routes.js:2@${refs.main}`] },
    { from: 'store', to: 'util', fromComponent: 'src/store', toComponent: 'src/util', citations: [`src/store/repo.js:1@${refs.main}`] },
  ]);
  assert.equal(mapped.counts.omitted, 2);

  // Two boxes on one component: the first box names it, and an arrow from either hides nothing.
  const { main } = await fixture();
  const twice = verifyDiagram({ ...inputOf(main, refs.main), source: 'd.mmd', markdown: false,
    text: 'flowchart TD\nweb[Web] --> api[API]\nui[web] --> api\napi --> store[Stores]\nstore2[store] --> web' });
  assert.deepEqual(twice.blocks[0].omitted, []);
  assert.equal(twice.blocks[0].arrows.length, 4);
  const back = verifyDiagram({ ...inputOf(main, refs.main), source: 'd.mmd', markdown: false,
    text: 'flowchart TD\nweb[Web]\nui[web] --> store[Stores]\napi[API]' });
  assert.deepEqual(back.blocks[0].omitted.map((entry) => [entry.from, entry.to]), [['web', 'api'], ['api', 'store']]);
});

test('[6.114] every block is reported with its starting line: a sequence diagram is not checkable, unread lines carry their file line, styling lines are display only', async () => {
  const report = await verified();
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.kind, 'diagram-verification');
  assert.equal(report.source, 'docs/architecture.md');
  assert.equal(report.claim, VERIFY_CLAIM);
  assert.equal(report.blocks.length, 2);
  assert.equal(report.blocks[0].startLine, 6);
  assert.equal(report.blocks[0].checkable, true);
  assert.equal(report.blocks[0].header, 'flowchart');
  assert.equal(report.blocks[0].direction, 'LR');
  assert.equal(report.blocks[0].reason, null);
  const second = report.blocks[1];
  assert.deepEqual({ startLine: second.startLine, header: second.header, checkable: second.checkable, reason: second.reason },
    { startLine: 19, header: 'sequenceDiagram', checkable: false, reason: NOT_CHECKABLE });
  assert.deepEqual(second.arrows, []);

  const unread = report.blocks[0].unread;
  assert.equal(unread.length, 1);
  assert.deepEqual({ line: unread[0].line, cite: unread[0].cite }, { line: 14, cite: 'docs/architecture.md:14' });
  assert.match(unread[0].reason, /^line 14 /);
  assert.equal(report.blocks[0].display, 1);
  assert.ok(DISPLAY_KEYWORDS.includes('classDef'));

  // Boxes and the read carry file lines.
  const web = report.blocks[0].boxes.find((box) => box.id === 'web');
  assert.deepEqual({ ...web }, { id: 'web', label: 'Web', line: 7, cite: 'docs/architecture.md:7',
    status: 'matched', component: 'src/web', rule: 'name', candidates: [] });
  assert.equal(report.blocks[0].nodes.find((node) => node.id === 'Browser').line, 12);
  assert.equal(report.blocks[0].edges[4].line, 11);

  assert.deepEqual(report.counts, { proven: 2, contradicted: 1, unproven: 3, notJudged: 1, omitted: 0, unread: 1, blocks: 2, checkable: 1 });
  assert.deepEqual(report.gaps, []);
  assert.equal(report.status, 'contradicted');
  assert.equal(verifyStatus(report), 'contradicted');

  const { refs, main } = await fixture();
  const input = { ...inputOf(main, refs.main), source: 'x.md', markdown: true };
  const lines = ARCHITECTURE_MD.split('\n');
  assert.equal(verifyDiagram({ ...input, text: oneBlock(lines[6], lines[7]) }).status, 'matches');
  assert.equal(verifyDiagram({ ...input, text: oneBlock(lines[11]) }).status, 'unproven');
  assert.equal(verifyDiagram({ ...input, text: oneBlock(lines[6], '  a --o b') }).status, 'unproven');
  assert.equal(verifyDiagram({ ...input, text: oneBlock(lines[6], lines[14]) }).status, 'matches');
  // A multi-line accDescr block is display text: no phantom box, nothing unread, nothing omitted.
  const describedBlock = verifyDiagram({ ...input, text: oneBlock('accDescr {', '  api', '  store', '}', lines[6]) });
  assert.deepEqual([describedBlock.status, describedBlock.blocks[0].display, describedBlock.blocks[0].omitted,
    describedBlock.blocks[0].boxes.map((box) => box.id)], ['matches', 4, [], ['web', 'api']]);
  assert.equal(verifyDiagram({ ...input, text: `${oneBlock(lines[6])}\n\`\`\`mermaid\npie\n\`\`\`\n` }).status, 'unproven');

  // An unclosed fence is a file gap, cited at its line; the block is still judged.
  const open = verifyDiagram({ ...input, text: `text\n\`\`\`mermaid\nflowchart LR\n${lines[6]}\n` });
  assert.deepEqual(open.gaps.map((gap) => [gap.line, gap.cite]), [[2, 'x.md:2']]);
  assert.match(open.gaps[0].reason, /never closed/);
  assert.equal(arrowAt(open, 4).verdict, 'proven');
  assert.equal(open.status, 'unproven');

  // A Markdown file with no mermaid block is refused.
  assert.throws(() => verifyDiagram({ ...input, text: '# Notes\n\n```js\nx\n```\n' }),
    (e) => e instanceof VerifyError && /^verify: x\.md holds no mermaid block/.test(e.message));

  // Front matter and an empty block are read without a throw.
  const empty = verifyDiagram({ ...input, text: '```mermaid\n```\n' });
  assert.deepEqual([empty.blocks[0].checkable, empty.blocks[0].header, empty.status], [false, null, 'unproven']);

  assert.equal(JSON.stringify(await verified()), JSON.stringify(await verified()));
  assert.equal(JSON.stringify(await verified({ mapping: MAPPING, depth: 3 })), JSON.stringify(await verified({ mapping: MAPPING, depth: 3 })));
});
