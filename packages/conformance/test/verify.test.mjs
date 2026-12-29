// Rows 6.113 to 6.116: the Mermaid blocks of a file, with their lines, the
// boxes of a diagram matched to the components of a model, each arrow judged
// through the claims engine, the report's outputs, and `mirofy verify`.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { diagramKind, mermaidBlocks } from '../../explain/src/verify-source.mjs';
import { matchBoxes, normaliseName, readMapping, VerifyError } from '../../explain/src/verify-match.mjs';
import {
  DEFAULT_DEPTH, DISPLAY_KEYWORDS, NOT_AN_ARROW, NOT_CHECKABLE, OUTSIDE, VERIFY_CLAIM, verifyDiagram, verifyStatus,
} from '../../explain/src/verify.mjs';
import { MAX_CLAIM_TEXT, MAX_CLAIMS, MAX_HOPS } from '../../explain/src/claims.mjs';
import { readRevisionSide, readWorkingSide } from '../../explain/src/impact-repo.mjs';
import { MAX_BODY } from '../../explain/src/pr-report.mjs';
import { importMermaid } from '../../import/src/mermaid.mjs';
import {
  commentText, mermaidText, renderVerifyBadge, renderVerifyMarkdown, renderVerifyMermaid, renderVerifyText, VERIFY_MARKER, verifyFailures,
} from '../../explain/src/verify-view.mjs';
import { verifyForRepository } from '../../explain/src/verify-repo.mjs';
import { callTool, TOOLS } from '../../mcp/src/server.mjs';
import { ARCHITECTURE_MD, makeVerifyFixture, MAPPING, SYNTHETIC_MODEL } from './helpers/verify-fixture.mjs';
import { isolatedGitEnv } from './helpers/autorun-fixture.mjs';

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
    && /verify: "notes\.txt" is not a Markdown or Mermaid file/.test(e.message));
  // The name is the caller's input: an escape, a C1 control or a bidi override is written out, never raw.
  assert.throws(() => diagramKind('a\u001b[2J\u009b\u202e.txt'), (e) => e instanceof VerifyError
    && !/[\u001b\u009b\u202e]/.test(e.message) && e.message.includes('a\\u001b[2J\\u009b\\u{202E}.txt'));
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

// Final verify review I4: a mermaid block in a block quote, or fenced inside a
// list item with four or more spaces (which GitHub renders), was skipped silently.
test('[6.113] a mermaid fence inside a block quote or indented beyond 3 spaces is a file gap at its line, so the status cannot be matches, found in linear time', async () => {
  const quoted = '# Arch\n\n> ```mermaid\n> flowchart TD\n>   web --> api\n> ```\n\n- item\n\n    ```Mermaid\n    flowchart TD\n    web --> api\n    ```\n'
    + '\n>> ~~~ mermaid\n';
  const read = mermaidBlocks(quoted, { markdown: true });
  assert.deepEqual(read.blocks, []);
  const said = (line) => `a mermaid block at line ${line} is inside a block quote or indented beyond 3 spaces and was not read`;
  assert.deepEqual(read.gaps, [{ line: 3, reason: said(3) }, { line: 10, reason: said(10) }, { line: 15, reason: said(15) }]);
  // A mermaid fence shown inside another fenced block is that block's text, and a read block is no gap.
  assert.deepEqual(mermaidBlocks('```md\n> ```mermaid\n    ```mermaid\n```\n', { markdown: true }).gaps, []);
  assert.deepEqual(mermaidBlocks(ARCHITECTURE_MD, { markdown: true }).gaps, []);

  const { refs, main } = await fixture();
  const input = { ...inputOf(main, refs.main), source: 'x.md', markdown: true };
  const lines = ARCHITECTURE_MD.split('\n');
  const both = verifyDiagram({ ...input, text: `${oneBlock(lines[6], lines[7])}\n> \`\`\`mermaid\n> flowchart TD\n> web --> store\n> \`\`\`\n` });
  assert.equal(arrowAt(both, 3).verdict, 'proven');
  assert.deepEqual(both.gaps.map((gap) => [gap.line, gap.cite]), [[7, 'x.md:7']]);
  assert.equal(both.status, 'unproven');
  // The counts say lines and file gaps apart, the same in every format.
  assert.deepEqual([both.counts.unread, both.counts.fileGaps], [0, 1]);
  assert.ok(renderVerifyText(both).includes('0 line(s) not read, 1 file gap(s)\n'), renderVerifyText(both));
  assert.ok(renderVerifyMarkdown(both).includes('\u00B7 lines not read 0 \u00B7 file gaps 1'), renderVerifyMarkdown(both));
  // With nothing else to read, the refusal says where the unread block is.
  assert.throws(() => verifyDiagram({ ...input, text: quoted }),
    (e) => e instanceof VerifyError && /holds no mermaid block;.*; 3 mermaid block\(s\) inside a block quote or indented beyond 3 spaces were not read: lines 3, 10, 15/.test(e.message));

  const started = Date.now();
  const long = `${'> '.repeat(100000)}x\n${' '.repeat(200000)}\`\`\`mermai\n${'>\t'.repeat(100000)}~~\n`;
  assert.deepEqual(mermaidBlocks(long, { markdown: true }).gaps, []);
  assert.ok(Date.now() - started < 2000, `${Date.now() - started} ms`);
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
  refused({ schemaVersion: 1, boxes: { x: 'src/nope' } }, /verify: the mapping file "mirofy-verify\.json": "x" maps to "src\/nope", which matches no component in the model/);
  refused({ boxes: { x: 3 } }, /"x" maps to a component id or null/);
  refused({ boxes: {}, extra: 1 }, /unknown field "extra"/);
  refused({ schemaVersion: 2, boxes: {} }, /schemaVersion 2 is not supported/);
  refused([], /is an object with "boxes"/);
  refused('x', /is an object with "boxes"/);
  refused({ schemaVersion: 1 }, /is an object with "boxes"/);
  refused({ boxes: { x: 3 } }, /conf\/map\.json/, { path: 'conf/map.json' });
  refused({ boxes: { 'x\u001b[2J\u202e': 'src/nope' } }, /"x\\u001b\[2J\\u\{202E\}" maps to/);
  assert.throws(() => read({ boxes: { 'x\u009b\u202e': 'src/nope' } }), (e) => e instanceof VerifyError && !/[\u001b\u009b\u202e]/.test(e.message));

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
    (e) => e instanceof VerifyError && /conf\/map\.json": "util" maps to "src\/nope"/.test(e.message));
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

  assert.deepEqual(report.counts, { proven: 2, contradicted: 1, unproven: 3, notJudged: 1, omitted: 0, unread: 1, fileGaps: 0, blocks: 2, checkable: 1 });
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
    (e) => e instanceof VerifyError && /^verify: "x\.md" holds no mermaid block/.test(e.message));

  // Front matter and an empty block are read without a throw.
  const empty = verifyDiagram({ ...input, text: '```mermaid\n```\n' });
  assert.deepEqual([empty.blocks[0].checkable, empty.blocks[0].header, empty.status], [false, null, 'unproven']);

  assert.equal(JSON.stringify(await verified()), JSON.stringify(await verified()));
  assert.equal(JSON.stringify(await verified({ mapping: MAPPING, depth: 3 })), JSON.stringify(await verified({ mapping: MAPPING, depth: 3 })));
});

// Row 6.115: text, Markdown, the redrawn diagram and the badge.

test('[6.115] the redrawn diagram keeps every node id and label, colours each arrow by its verdict and adds omitted dependencies dashed', async () => {
  const { refs } = await fixture();
  const report = await verified({ mapping: MAPPING });
  const out = renderVerifyMermaid(report);
  const lines = out.split('\n');
  assert.equal(lines[0], `%% mirofy verify: docs/architecture.md:6 @ ${refs.main}, depth 1`);
  for (const expected of ['flowchart LR', 'web["Web"]', 'store[("Stores")]', 'Browser(("Browser"))', 'web -->|"\u2713 proven"| api',
    'store -->|"\u2717 contradicted"| api', 'api -.-|"not judged"| util', '  linkStyle 0 stroke:#067a50,stroke-width:2px',
    '  linkStyle 2 stroke:#ca2247,stroke-width:2px', 'api -.->|"+ omitted"| util', '%% not read: line 14']) {
    assert.ok(out.includes(expected), expected);
  }
  const omittedAt = lines.findIndex((line) => line.includes('"+ omitted"'));
  const omittedIndex = lines.slice(0, omittedAt).filter((line) => /-->|---|-\.-|-\.->/.test(line) && !line.startsWith('%%')).length;
  assert.ok(out.includes(`linkStyle ${omittedIndex} stroke:#7c3aed,stroke-width:2px,stroke-dasharray:4 3`));

  const read = importMermaid(out);
  const original = report.blocks[0];
  assert.deepEqual(read.flow.nodes.map((node) => node.id).sort(), original.nodes.map((node) => node.id).sort());
  assert.equal(read.flow.edges.length, original.edges.length + original.omitted.length);
  assert.ok(read.gaps.every((gap) => /linkStyle/.test(gap.text ?? gap.reason ?? '')), JSON.stringify(read.gaps));

  assert.throws(() => renderVerifyMermaid(report, { block: 1 }), (e) => e instanceof VerifyError && /not checkable/.test(e.message));
  assert.throws(() => renderVerifyMermaid(report, { block: 9 }), (e) => e instanceof VerifyError && /out of range/.test(e.message));
  assert.equal(renderVerifyMermaid(report, { block: 0 }), out);
  assert.equal(renderVerifyMermaid(await verified({ mapping: MAPPING })), out);

  const nested = verifyDiagram({ ...inputOf((await fixture()).main, refs.main), source: 'n.mmd', markdown: false,
    text: 'flowchart TB\nsubgraph one [One]\n  web --> api\n  subgraph two [Two]\n    store\n  end\nend\nweb ==> store\napi <--> store\n' });
  const drawn = renderVerifyMermaid(nested);
  const back = importMermaid(drawn);
  assert.deepEqual(back.flow.subgraphs.map((sg) => [sg.label, sg.parent]), [['One', null], ['Two', 0]]);
  assert.deepEqual(back.flow.edges.slice(0, 3).map((edge) => edge.kind), ['directed', 'directed', 'bidirectional']);
  assert.equal(back.flow.edges.length, 3 + nested.blocks[0].omitted.length);
});

test('[6.115] a hostile label cannot leave its quotes or add a directive, a click or a style to the redrawn diagram', () => {
  const hostile = 'x"]; click b call alert(1); %%{init: {"theme":"dark"}}%%\nstyle b fill:#f00 `y` \u202E\u001b\u0085';
  const block = {
    index: 0, startLine: 3, header: 'flowchart', checkable: true, reason: null, direction: 'LR\nstyle b fill:#f00',
    boxes: [{ id: 'click', label: 'click', line: 1, cite: 'docs/%%{init}.md:1' }, { id: 'b', label: hostile, line: 2, cite: 'docs/%%{init}.md:2' }],
    nodes: [{ id: 'click', label: 'click', type: 'backend', line: 1 }, { id: 'b', label: hostile, type: 'backend', line: 2 }],
    edges: [{ from: 'click', to: 'b', label: hostile, line: 2, link: '-->', kind: 'directed' }],
    subgraphs: [{ label: hostile, line: 1, parent: null, nodes: ['b'] }],
    arrows: [{ edge: 0, from: 'click', to: 'b', label: hostile, line: 2, cite: 'docs/%%{init}.md:2', link: '-->', verdict: 'proven',
      reason: 'path', detail: hostile, chain: null, hops: 1, citations: [], blockedBy: [], candidates: null, reversed: null }],
    notJudged: [], omitted: [{ from: 'click', to: 'b', fromComponent: 'a', toComponent: 'b', citations: [] }],
    unread: [{ line: 5, cite: 'x', reason: hostile }], display: 0,
  };
  const report = { schemaVersion: 1, kind: 'diagram-verification', source: 'docs/%%{init}.md', revision: `a\n${hostile}`, commit: null, depth: 1,
    mapping: null, status: 'matches', counts: { proven: 1, contradicted: 0, unproven: 0, notJudged: 0, omitted: 1, unread: 1, blocks: 1, checkable: 1 },
    gaps: [], blocks: [block], claim: 'c' };
  const out = renderVerifyMermaid(report);
  assert.ok(!out.includes('%%{'), '%%{ nowhere');
  assert.ok(!out.includes('\u202E') && !out.includes('\u001b') && !out.includes('\u0085'));
  for (const line of out.split('\n')) {
    const trimmed = line.trim();
    assert.ok(!/^(click|style|classDef)\s/.test(trimmed) && !trimmed.startsWith('%%{'), trimmed);
    assert.ok(!/^linkStyle/.test(trimmed) || /^linkStyle \d+ stroke:#[0-9a-f]{6},stroke-width:2px(,stroke-dasharray:4 3)?$/.test(trimmed), trimmed);
  }
  const bLine = out.split('\n').find((line) => line.trim().startsWith('b['));
  assert.equal(bLine.split('"').length - 1, 2, bLine);
  for (const part of ['\\u{202E}', '#27;', '#96;', '#37;', '#133;']) assert.ok(out.includes(part), part);
  assert.ok(out.includes('click_["click"]'));
  assert.equal(commentText('a%{b}\n'), 'a%25%7Bb%7D%0A');
  assert.equal(mermaidText('a"b\u202E`'), 'a#quot;b\\u{202E}#96;');
  assert.ok(out.split('\n').every((line) => !line.includes('\n')));
  assert.ok(importMermaid(out).flow.nodes.length >= 2);
  const md = renderVerifyMarkdown(report);
  assert.ok(!md.includes('\u202E') && !md.includes('\u001b'));
});

test('[6.115] text and markdown list every arrow with its verdict, its diagram line and its code citations, every diagram string inert', async () => {
  const { refs } = await fixture();
  const report = await verified();
  const out = renderVerifyText(report);
  assert.ok(out.startsWith(`Diagram "docs/architecture.md" at ${refs.main.slice(0, 12)}, depth 1: contradicted\n`));
  assert.ok(out.includes('docs/architecture.md:9  \u2717 contradicted  "Stores" -> "API"'));
  assert.ok(out.includes(`src/api/routes.js:1@${refs.main.slice(0, 12)}`));
  assert.ok(out.includes('not judged'));
  assert.ok(out.includes('not read: docs/architecture.md:14'));
  assert.ok(out.includes('block 2 at docs/architecture.md:19 not checkable'));
  assert.ok(out.includes('VERIFY_CLAIM') || out.includes(VERIFY_CLAIM));
  assert.equal(renderVerifyText(report), out);

  const tweak = (label) => ({ ...report, blocks: report.blocks.map((block) => (block.checkable
    ? { ...block, boxes: block.boxes.map((box) => (box.id === 'web' ? { ...box, label } : box)) } : block)) });
  const hostile = tweak('a|b @org/team \u202E');
  const textOut = renderVerifyText(hostile);
  assert.ok(textOut.includes('\\u{202E}') && !textOut.includes('\u202E'));
  // Details and reasons read as written: quotes and backslashes stay, controls (a newline too) and bidi characters are escaped.
  assert.ok(out.includes('contradicted  "Stores" -> "API": No path from "src/store" to "src/api" in the model.'), out);
  assert.ok(out.includes('not read: docs/architecture.md:14 line 14 is not a node or edge this reader understands: "api --o store"'), out);
  const said = { ...report, blocks: report.blocks.map((block) => (block.checkable ? { ...block,
    arrows: block.arrows.map((arrow) => (arrow.line === 9 ? { ...arrow, detail: 'from "a" C:\\x\nstyle a\u001b\u009b\u202e.' } : arrow)) } : block)) };
  const saidOut = renderVerifyText(said);
  // An unresolved import holding an arrow back says so, with its line and specifier; an unread file is named as one.
  const held = { ...report, blocks: report.blocks.map((block) => (block.checkable ? { ...block,
    arrows: block.arrows.map((arrow) => (arrow.line === 9 ? { ...arrow, verdict: 'unproven', reason: 'blocked', blockedBy: [
      { path: 'src/util/a.ts', adapter: 'imports', cite: 'src/util/a.ts:1@r',
        reason: 'import of "@/api/routes" at line 1 was not resolved to a file or a declared package, so where it leads is not known' },
      { path: 'src/util/Widget.vue', adapter: null, cite: 'src/util/Widget.vue@r',
        reason: 'no import reader reads this file (.vue), so what it imports is not known' }] } : arrow)) } : block)) };
  const heldOut = renderVerifyText(held);
  assert.ok(heldOut.includes('      src/util/a.ts:1 import "@/api/routes" not resolved\n'), heldOut);
  assert.ok(heldOut.includes('      unread: src/util/Widget.vue\n') && !heldOut.includes('unread: src/util/a.ts'), heldOut);
  const heldMd = renderVerifyMarkdown(held);
  assert.ok(heldMd.includes('`src/util/a.ts:1` import `@/api/routes` not resolved'), heldMd);
  assert.ok(heldMd.includes('unread `src/util/Widget.vue`') && !heldMd.includes('unread `src/util/a.ts`'), heldMd);
  assert.ok(saidOut.includes('from "a" C:\\x\\u000astyle a\\u001b\\u009b\\u{202E}.'), saidOut);
  assert.ok(!/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202e]/.test(saidOut));
  const md = renderVerifyMarkdown(hostile);
  assert.equal(md.split('\n')[0], VERIFY_MARKER);
  assert.ok(md.includes('```mermaid') && md.includes('| Line | Arrow | Verdict | Evidence |'));
  assert.ok(md.includes('a\\|b') && md.includes('@\u200Dorg') && !md.includes('\u202E') && !md.includes('@org'));
  assert.ok(md.includes('> '));

  const many = Array.from({ length: 3000 }, (_, i) => ({ id: `n${i}`, label: `${'L'.repeat(299)}${i % 10}`, line: i + 1, cite: `big.md:${i + 1}`,
    status: 'matched', component: 'c', rule: 'id', candidates: [] }));
  const big = { ...report, blocks: [{ ...report.blocks[0], boxes: many, nodes: many.map((m) => ({ id: m.id, label: m.label, type: 'backend', line: m.line })),
    edges: many.map((m, i) => ({ from: m.id, to: many[(i + 1) % many.length].id, label: null, line: m.line, link: '-->', kind: 'directed' })),
    arrows: many.map((m, i) => ({ edge: i, from: m.id, to: many[(i + 1) % many.length].id, label: null, line: m.line, cite: m.cite, link: '-->',
      verdict: 'proven', reason: 'path', detail: 'd', chain: null, hops: 1, citations: [], blockedBy: [], candidates: null, reversed: null })),
    notJudged: [], omitted: [], unread: [] }] };
  const bigMd = renderVerifyMarkdown(big);
  assert.ok(bigMd.length <= MAX_BODY);
  assert.ok(bigMd.includes('\u2026and'));
  assert.ok(renderVerifyText(big, { top: 5 }).includes('\u2026and 2995 more'));

  assert.deepEqual(verifyFailures(report), ['docs/architecture.md:9 "Stores" -> "API" contradicted']);
});

test('[6.115] the badge names the commit last matched, or how many arrows are contradicted, in the same bytes every time', async () => {
  const { refs, main } = await fixture();
  const badge = renderVerifyBadge(await verified());
  assert.ok(badge.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(badge.includes('role="img"') && badge.includes('<title>diagram: 1 contradicted</title>') && !badge.includes('<script'));
  assert.ok(badge.includes('>1 contradicted<') && badge.includes('fill="#ca2247"'));
  assert.equal(renderVerifyBadge(await verified()), badge);

  const lines = ARCHITECTURE_MD.split('\n');
  const only = (revision, ...rows) => verifyDiagram({ ...inputOf(main, refs.main), revision, source: 'x.md', markdown: true,
    text: `\`\`\`mermaid\n${[lines[5], ...rows].join('\n')}\n\`\`\`\n` });
  const matches = renderVerifyBadge(only(refs.main, lines[6], lines[7]));
  assert.ok(matches.includes(`matches @${refs.main.slice(0, 7)}<`) && matches.includes('fill="#067a50"'));
  assert.ok(renderVerifyBadge(only('working-tree', lines[6], lines[7])).includes('matches @working-tree<'));
  assert.ok(renderVerifyBadge(only(null, lines[6], lines[7])).includes('>matches<'));
  const unproven = renderVerifyBadge(only(refs.main, lines[11]));
  assert.ok(unproven.includes('>unproven<') && unproven.includes('fill="#9e5a00"'));
  assert.equal(renderVerifyBadge(only(refs.main, lines[6], lines[7])), matches);
});

test('[6.115] a node whose id the flow lexer reads as a keyword is renamed and its label keeps its braces inside the quotes', () => {
  const label = 'x} click a call alert(1) {';
  const nodes = ['accDescr', 'AccTitle', 'href', 'call', 'class', 'classDef', 'default', 'direction', 'interpolate']
    .map((id, i) => ({ id, label, type: i % 2 ? 'security' : 'messagebus', line: i + 1 }));
  const block = { index: 0, startLine: 1, header: 'flowchart', checkable: true, reason: null, direction: 'LR',
    boxes: nodes.map((n) => ({ ...n, cite: `d.md:${n.line}` })), nodes, edges: [], subgraphs: [], arrows: [], notJudged: [], omitted: [], unread: [], display: 0 };
  const report = { schemaVersion: 1, kind: 'diagram-verification', source: 'd.md', revision: null, commit: null, depth: 1, mapping: null,
    status: 'unproven', counts: { proven: 0, contradicted: 0, unproven: 0, notJudged: 0, omitted: 0, unread: 0, blocks: 1, checkable: 1 },
    gaps: [], blocks: [block], claim: 'c' };
  const out = renderVerifyMermaid(report);
  for (const line of out.split('\n').slice(3)) {
    if (!line.trim()) continue;
    assert.ok(!/^\s*(accDescr|accTitle|href|call|class|classDef|default|direction|interpolate)\b/i.test(line), line);
    const inner = line.slice(line.indexOf('"') + 1, line.lastIndexOf('"'));
    assert.ok(!/[{}]/.test(inner), line);
  }
  assert.ok(out.includes('accDescr_{{"x#125; click a call alert(1) #123;"}}') || out.includes('accDescr_{"x#125; click a call alert(1) #123;"}'), out);
  assert.equal(importMermaid(out).flow.nodes.length, nodes.length);
});

test('[6.115] the Markdown table shows the detail of each arrow, its candidates and the acknowledgements a contradiction rests on, and a huge report still ends with the claim', async () => {
  const report = await verified();
  const md = renderVerifyMarkdown(report);
  const row = (line) => md.split('\n').find((l) => l.startsWith(`| \`docs/architecture.md:${line}\``));
  assert.match(row(10), /the shortest path takes 2 hops/);
  assert.match(row(13), /candidates for the tail:.*`scripts\/util`, `src\/util`/);
  assert.match(row(12), /matches no component/);
  assert.match(row(9), /no path|reverse path/);
  const edit = (line, patch) => ({ ...report, blocks: report.blocks.map((b) => (b.checkable
    ? { ...b, arrows: b.arrows.map((a) => (a.line === line ? { ...a, ...patch } : a)) } : b)) });
  assert.match(renderVerifyMarkdown(edit(9, { restsOnAcknowledgements: 2 })), /rests on 2 acknowledged gap/);
  assert.match(renderVerifyMarkdown(edit(12, { reason: 'unselectable', detail: 'the component id "*" cannot be named in a claim' })), /cannot be named in a claim/);

  const omitted = Array.from({ length: 6 }, (_, i) => ({ from: 'web', to: 'api', fromComponent: 'a', toComponent: 'b', citations: [{ cite: `f.js:${i}@r` }, { cite: `g.js:${i}@r` }, { cite: `h.js:${i}@r` }, { cite: `i.js:${i}@r` }] }));
  const withOmitted = { ...report, blocks: report.blocks.map((b) => (b.checkable ? { ...b, omitted } : b)) };
  assert.ok(renderVerifyMarkdown(withOmitted).includes('\u2026and 1 more'));
  assert.ok(renderVerifyText(withOmitted).includes('\u2026and 1 more'));

  const manyBlocks = { ...report, blocks: Array.from({ length: 3000 }, (_, i) => ({ ...report.blocks[1], startLine: i + 1, reason: 'r'.repeat(400) })) };
  const huge = renderVerifyMarkdown(manyBlocks);
  assert.ok(huge.length <= MAX_BODY);
  assert.ok(huge.startsWith(VERIFY_MARKER) && huge.includes('cut to fit'));
  assert.ok(huge.includes('> Each arrow is read as'));
});

// Row 6.116: `mirofy verify` over the repository.

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../core/bin/mirofy.mjs');
const gitEnv = { ...process.env, ...isolatedGitEnv(tmp) };
/** `mirofy verify ...` in `cwd`. */
const runVerify = (cwd, ...args) => spawnSync(process.execPath, [cli, 'verify', ...args], { cwd, env: gitEnv, encoding: 'utf8' });
/** A fresh fixture repository of its own, for a test that changes its working tree. */
const freshFixture = (name) => makeVerifyFixture(fs.mkdtempSync(path.join(tmp, `${name}-`)));
const jsonOf = (ran) => {
  assert.equal(ran.stderr, '', ran.stderr);
  return JSON.parse(ran.stdout);
};
const verdicts = (report) => report.blocks.flatMap((block) => block.arrows).map((arrow) => [arrow.line, arrow.verdict]);

test('[6.116] mirofy verify scans the repository in place and prints each arrow with its verdict and citations', async () => {
  const { dir, refs } = freshFixture('cli-text');
  const ran = runVerify(dir, 'docs/architecture.md');
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(ran.stderr, '');
  assert.ok(ran.stdout.includes('docs/architecture.md:9  \u2717 contradicted'), ran.stdout);
  assert.ok(ran.stdout.includes(`src/api/routes.js:1@${refs.main.slice(0, 12)}`), ran.stdout);
  assert.equal(runVerify(dir, 'docs/architecture.md').stdout, ran.stdout);

  const elsewhere = fs.mkdtempSync(path.join(tmp, 'cwd-'));
  const diagram = path.join(dir, 'docs', 'architecture.md');
  assert.equal(runVerify(elsewhere, diagram, '--repo', dir).stdout, ran.stdout);
  assert.equal(runVerify(elsewhere, diagram, dir).stdout, ran.stdout);

  const json = jsonOf(runVerify(dir, 'docs/architecture.md', '--format', 'json'));
  assert.deepEqual(json, JSON.parse(JSON.stringify((await verifyForRepository(dir, { diagram })).report)));
  assert.equal(json.revision, refs.main);
  assert.equal(json.commit, refs.main);
  assert.equal(json.status, 'contradicted');
  assert.deepEqual(jsonOf(runVerify(dir, 'docs/architecture.md', '--json')), json);

  // A diagram outside the directory is cited from the working directory, never by a home path.
  const outside = path.join(path.dirname(dir), 'notes', 'arch.md');
  fs.mkdirSync(path.dirname(outside), { recursive: true });
  fs.writeFileSync(outside, ARCHITECTURE_MD);
  const away = jsonOf(runVerify(dir, outside, '--format', 'json'));
  assert.equal(away.source, '../notes/arch.md');
  assert.equal(arrowAt(away, 9).cite, '../notes/arch.md:9');
  assert.equal(away.revision, refs.main);

  // The mapping file in the directory is read with no flag, and is not a change to the code.
  fs.writeFileSync(path.join(dir, 'mirofy-verify.json'), JSON.stringify(MAPPING));
  const mapped = jsonOf(runVerify(dir, 'docs/architecture.md', '--format', 'json'));
  assert.equal(arrowAt(mapped, 13).verdict, 'contradicted');
  assert.equal(mapped.mapping, 'mirofy-verify.json');
  assert.equal(mapped.revision, refs.main);
});

test('[6.116] --ci exits 1 on a contradicted arrow and 0 when every arrow is proven or unproven', () => {
  const { dir } = freshFixture('cli-ci');
  const failed = runVerify(dir, 'docs/architecture.md', '--ci');
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stderr, /mirofy verify: --ci: docs\/architecture\.md:9 "Stores" -> "API" contradicted/);
  assert.equal(runVerify(dir, 'docs/architecture.md').status, 0);

  fs.writeFileSync(path.join(dir, 'docs', 'ok.mmd'), 'flowchart LR\n  web --> api\n  web --> store\n');
  const ok = runVerify(dir, 'docs/ok.mmd', '--ci', '--format', 'json');
  assert.equal(ok.status, 0, ok.stderr);
  const okReport = JSON.parse(ok.stdout);
  assert.deepEqual(verdicts(okReport), [[2, 'proven'], [3, 'unproven']]);
  assert.equal(arrowAt(okReport, 3).reason, 'indirect');

  fs.writeFileSync(path.join(dir, 'docs', 'seq.md'), '# Calls\n\n```mermaid\nsequenceDiagram\n  web->>api: GET /cart\n```\n');
  const seq = runVerify(dir, 'docs/seq.md', '--ci', '--format', 'json');
  assert.equal(seq.status, 0, seq.stderr);
  assert.equal(JSON.parse(seq.stdout).status, 'unproven');
});

test('[6.116] --out, --badge and --format mermaid write their files without changing what is scanned, and a changed file is cited as the working tree', () => {
  const { dir, refs } = freshFixture('cli-files');
  const args = ['docs/architecture.md', '--format', 'mermaid', '--out', 'docs/out/arch.mmd', '--badge', 'docs/arch.svg'];
  const first = runVerify(dir, ...args);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stdout, 'mirofy verify: 2 proven, 1 contradicted, 3 unproven, 0 omitted -> "docs/out/arch.mmd"\n');
  const mermaid = fs.readFileSync(path.join(dir, 'docs', 'out', 'arch.mmd'));
  const badge = fs.readFileSync(path.join(dir, 'docs', 'arch.svg'));
  assert.ok(String(mermaid).startsWith(`%% mirofy verify: docs/architecture.md:6 @ ${refs.main}, depth 1\n`), String(mermaid));
  assert.ok(String(badge).includes('>1 contradicted<'));
  const second = runVerify(dir, ...args);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(second.stdout, first.stdout);
  assert.ok(fs.readFileSync(path.join(dir, 'docs', 'out', 'arch.mmd')).equals(mermaid));
  assert.ok(fs.readFileSync(path.join(dir, 'docs', 'arch.svg')).equals(badge));
  fs.rmSync(path.join(dir, 'docs', 'out'), { recursive: true });
  fs.rmSync(path.join(dir, 'docs', 'arch.svg'));

  // An untracked diagram and the badge it writes are not changes to the code.
  fs.writeFileSync(path.join(dir, 'docs', 'ok2.mmd'), 'flowchart LR\n  web --> api\n  api --> store\n');
  const ok = jsonOf(runVerify(dir, 'docs/ok2.mmd', '--badge', 'docs/ok2.svg', '--format', 'json'));
  assert.equal(ok.revision, refs.main);
  assert.equal(ok.status, 'matches');
  assert.ok(fs.readFileSync(path.join(dir, 'docs', 'ok2.svg'), 'utf8').includes(`matches @${refs.main.slice(0, 7)}`));

  // A change to the code is: the working tree is cited as such, at its commit.
  fs.appendFileSync(path.join(dir, 'src', 'web', 'app.js'), 'export const ready = true;\n');
  const changed = jsonOf(runVerify(dir, 'docs/architecture.md', '--format', 'json'));
  assert.equal(changed.revision, 'working-tree');
  assert.equal(changed.commit, refs.main);
  assert.deepEqual(cites(arrowAt(changed, 7).citations), ['src/web/app.js:1@working-tree']);
});

test('[6.116] --model and --graph check against an existing scan, and every bad input exits 2 with the reason and writes nothing', () => {
  const { dir } = freshFixture('cli-scan');
  const work = fs.mkdtempSync(path.join(tmp, 'scan-'));
  const mapped = spawnSync(process.execPath, [cli, 'map', '.', path.join(work, 'm.html'), '--out', path.join(work, 'scan'), '--quiet'],
    { cwd: dir, env: gitEnv, encoding: 'utf8' });
  assert.equal(mapped.status, 0, mapped.stderr);
  const model = path.join(work, 'scan', 'model.json');
  const graph = path.join(work, 'scan', 'evidence-graph.json');
  const scanned = jsonOf(runVerify(dir, 'docs/architecture.md', '--format', 'json'));
  const fromScan = jsonOf(runVerify(dir, 'docs/architecture.md', '--model', model, '--graph', graph, '--format', 'json'));
  assert.deepEqual(verdicts(fromScan), verdicts(scanned));
  assert.equal(fromScan.commit, null);

  const plain = fs.mkdtempSync(path.join(tmp, 'plain-'));
  fs.writeFileSync(path.join(plain, 'd.mmd'), 'flowchart LR\n  a --> b\n');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'flowchart LR\n  a --> b\n');
  fs.writeFileSync(path.join(dir, 'docs', 'plain.md'), '# No diagram\n\n```js\nconst x = 1;\n```\n');
  const stale = path.join(work, 'stale.json');
  fs.writeFileSync(stale, JSON.stringify({ schemaVersion: 1, boxes: { api: 'src/gone' } }));
  const out = path.join(work, 'never.txt');
  const blocker = path.join(work, 'blocker');
  fs.writeFileSync(blocker, 'a file, not a directory\n');
  const mappingFile = path.join(work, 'mapping.json');
  fs.writeFileSync(mappingFile, JSON.stringify(MAPPING));
  const rulesFile = path.join(work, 'rules.json');
  fs.writeFileSync(rulesFile, '{"rules": []}\n');
  const gitConfig = fs.readFileSync(path.join(dir, '.git', 'config'));
  const appBefore = fs.readFileSync(path.join(dir, 'src', 'web', 'app.js'));
  /** @type {Array<[string[], RegExp]>} */
  const refused = [
    [['docs/architecture.md', '--model', model], /--model and --graph/],
    [['docs/architecture.md', '--depth', '0'], /--depth/],
    [['docs/architecture.md', '--depth', '65'], /--depth/],
    [['docs/architecture.md', '--format', 'html'], /--format/],
    [['docs/architecture.md', '--block', '1'], /--block/],
    [['docs/architecture.md', '--format', 'mermaid', '--block', '2'], /not checkable/],
    [['docs/architecture.md', '--format', 'mermaid', '--block', '3'], /out of range/],
    [['docs/architecture.md', '--frobnicate'], /unknown flag "--frobnicate"/],
    [['docs/none.md'], /no diagram at/],
    [['notes.txt'], /not a Markdown or Mermaid file/],
    [['docs/plain.md'], /no mermaid block/],
    [['docs/architecture.md', '--mapping', stale], /matches no component/],
    [[path.join(plain, 'd.mmd'), plain], /not a git repository with a commit/],
    // A place that cannot be written is input it cannot use: exit 2, never a stack trace --ci reads as 1.
    [['docs/architecture.md', '--out', path.join(blocker, 'out.txt')], /could not write .*blocker.*out\.txt/],
    [['docs/architecture.md', '--ci', '--badge', path.join(blocker, 'b.svg')], /could not write/],
    // An output never replaces the code it is checked against, the diagram, the mapping file or the other output.
    [['docs/architecture.md', '--badge', 'src/web/app.js'], /--badge names "src\/web\/app\.js", a file the scan reads as code/],
    [['docs/architecture.md', '--out', 'src/api/new.ts'], /a file the scan reads as code/],
    [['docs/architecture.md', '--out', 'package.json'], /a file the scan reads as code/],
    [['docs/architecture.md', '--model', model, '--graph', graph, '--out', 'src/store/repo.js'], /a file the scan reads as code/],
    [['docs/architecture.md', '--out', 'docs/architecture.md'], /--out names the diagram itself/],
    [['docs/architecture.md', '--mapping', mappingFile, '--badge', mappingFile], /--badge names the mapping file/],
    [['docs/architecture.md', '--out', 'docs/x.svg', '--badge', 'docs/x.svg'], /--out and --badge name the same file/],
    // Nor the rule file it reads, present or not, nor anything inside .git.
    [['docs/architecture.md', '--out', 'architecture-rules.json'], /--out names the rule file, "architecture-rules\.json"/],
    [['docs/architecture.md', '--rules', rulesFile, '--badge', rulesFile], /--badge names the rule file/],
    [['docs/architecture.md', '--model', model, '--graph', graph, '--out', 'architecture-rules.json'], /--out names the rule file/],
    [['docs/architecture.md', '--out', '.git/config'], /--out names "\.git\/config", inside \.git/],
    [['docs/architecture.md', '--badge', '.git/hooks/x.svg'], /--badge names .*inside \.git/],
    // A rule file named on the command line must exist; the default one is read only when present.
    [['docs/architecture.md', '--rules', 'nope.json'], /no rule file at "nope\.json"/],
    [['docs/architecture.md', '--model', model, '--graph', graph, '--rules', 'nope.json'], /no rule file at/],
  ];
  for (const [args, reason] of refused) {
    const ran = runVerify(dir, '--out', out, '--badge', `${out}.svg`, ...args);
    assert.equal(ran.status, 2, `${args.join(' ')}: ${ran.stderr}`);
    assert.match(ran.stderr, reason, args.join(' '));
    assert.match(ran.stderr, /^verify: |^mirofy verify: /, args.join(' '));
    assert.equal(ran.stdout, '', args.join(' '));
    assert.ok(!fs.existsSync(out) && !fs.existsSync(`${out}.svg`), args.join(' '));
  }
  assert.ok(fs.readFileSync(path.join(dir, 'src', 'web', 'app.js')).equals(appBefore));
  assert.ok(!fs.existsSync(path.join(dir, 'src', 'api', 'new.ts')) && !fs.existsSync(path.join(dir, 'docs', 'x.svg')));
  assert.equal(fs.readFileSync(mappingFile, 'utf8'), JSON.stringify(MAPPING));
  assert.equal(fs.readFileSync(rulesFile, 'utf8'), '{"rules": []}\n');
  assert.ok(fs.readFileSync(path.join(dir, '.git', 'config')).equals(gitConfig));
  assert.ok(!fs.existsSync(path.join(dir, 'architecture-rules.json')) && !fs.existsSync(path.join(dir, '.git', 'hooks', 'x.svg')));

  // Both outputs or neither: a badge that cannot be written leaves --out as it was, absent or not.
  const tooLong = path.join(work, `${'b'.repeat(300)}.svg`);
  for (const before of [null, 'an earlier report\n']) {
    if (before === null) fs.rmSync(out, { force: true }); else fs.writeFileSync(out, before);
    const ran = runVerify(dir, 'docs/architecture.md', '--out', out, '--badge', tooLong);
    assert.equal(ran.status, 2, ran.stderr);
    assert.match(ran.stderr, /^verify: could not write /);
    assert.equal(fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : null, before);
    assert.deepEqual(fs.readdirSync(work).filter((name) => name.endsWith('.tmp')), []);
  }

  // A name the caller gives is written out in every message: no escape, C1 control or bidi override reaches the terminal raw.
  const hostile = 'x\u001b[2J\u009b\u202e';
  for (const args of [[`docs/${hostile}.md`], [`docs/${hostile}.txt`], ['docs/architecture.md', '--format', hostile],
    ['docs/architecture.md', `--${hostile}`], ['docs/architecture.md', '--mapping', path.join(work, `${hostile}.json`)],
    [path.join(plain, 'd.mmd'), path.join(plain)]]) {
    const ran = runVerify(dir, ...args);
    assert.equal(ran.status, 2, ran.stderr);
    assert.ok(!/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202e]/.test(ran.stderr), JSON.stringify(ran.stderr.slice(0, 300)));
  }
  assert.match(runVerify(dir, `docs/${hostile}.md`).stderr, /^verify: no diagram at "docs\/x\\u001b\[2J\\u009b\\u\{202E\}\.md"/);
});

// Final review C1 and C2: a file no reader opens, or an import the scan could
// not resolve, in a component on the way could hide the path an arrow draws.

/** `util --> api` over a fresh fixture with `files` added to the working tree. */
async function utilToApi(name, files) {
  const { dir } = freshFixture(name);
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  fs.writeFileSync(path.join(dir, 'docs', 'up.mmd'), 'flowchart LR\n  util --> api\n');
  fs.writeFileSync(path.join(dir, 'mirofy-verify.json'), JSON.stringify(MAPPING));
  const { report } = await verifyForRepository(dir, { diagram: path.join(dir, 'docs', 'up.mmd') });
  return { dir, report, arrow: arrowAt(report, 2) };
}

test('[6.114] an unread .vue or .mdx file a component owns holds a contradiction back: the arrow is unproven, blocked, naming the file', async () => {
  const { arrow: plain } = await utilToApi('owned-none', {});
  assert.equal(plain.verdict, 'contradicted', plain.detail);
  for (const [file, body] of [
    ['src/util/Widget.vue', '<script setup>import { handle } from "../api/routes.js"</script>\n'],
    ['src/util/notes.mdx', 'import { handle } from "../api/routes.js"\n\n# Notes\n'],
  ]) {
    const { dir, report, arrow } = await utilToApi(`owned-${path.extname(file).slice(1)}`, { [file]: body });
    assert.equal(arrow.verdict, 'unproven', `${file}: ${arrow.detail}`);
    assert.equal(arrow.reason, 'blocked');
    assert.deepEqual(arrow.blockedBy.map((gap) => gap.path), [file]);
    assert.match(arrow.detail, /1 unread file\(s\) could hide one/);
    assert.notEqual(report.status, 'contradicted');
    const ran = runVerify(dir, 'docs/up.mmd', '--ci');
    assert.equal(ran.status, 0, ran.stderr);
    assert.ok(!ran.stdout.includes('\u2717 contradicted'), ran.stdout);
    assert.ok(ran.stdout.includes(file), ran.stdout);
  }
});

// Re-review of those fixes: one template-only .vue file no tail reaches made
// every contradiction blocked, so --ci could never fail in a Vue repository.
test('[6.114] only what the tail reaches holds a contradiction back: a .vue file or an unresolved import elsewhere leaves the arrow contradicted', async () => {
  for (const [name, files] of /** @type {Array<[string, Record<string, string>]>} */ ([
    ['far-vue', { 'src/web/Page.vue': '<template><p>Shop</p></template>\n' }],
    ['far-alias', { 'src/web/a.ts': "import { handle } from '@/api/routes';\nexport const a = handle;\n" }],
    ['far-bare', { 'src/web/b.js': "export { handle } from 'shop-api/routes';\n" }],
  ])) {
    const { dir, arrow } = await utilToApi(name, files);
    assert.equal(arrow.verdict, 'contradicted', `${name}: ${arrow.detail}`);
    assert.deepEqual(arrow.blockedBy, []);
    // The whole architecture diagram keeps its contradiction, and --ci fails on it.
    const ci = runVerify(dir, 'docs/architecture.md', '--ci');
    assert.equal(ci.status, 1, `${name}: ${ci.stdout}`);
    assert.match(ci.stderr, /docs\/architecture\.md:9 "Stores" -> "API" contradicted/);
  }
  // store reaches util: an alias in util still holds store --> api back, cited at its line.
  const { dir } = freshFixture('near-alias');
  fs.writeFileSync(path.join(dir, 'src', 'util', 'a.ts'), "import { handle } from '@/api/routes';\n");
  const near = arrowAt((await verifyForRepository(dir, { diagram: path.join(dir, 'docs', 'architecture.md') })).report, 9);
  assert.equal(near.verdict, 'unproven', near.detail);
  assert.deepEqual(near.blockedBy.map((gap) => gap.cite), ['src/util/a.ts:1@working-tree']);
});

test('[6.114] an import the scan could not resolve, a path alias, holds a contradiction back, cited at its line, over the working tree and over an existing scan', async () => {
  /** @type {Array<[string, Record<string, string>, string]>} */
  const aliases = [
    ['alias-at', { 'src/util/a.ts': "import { handle } from '@/api/routes';\nexport const a = handle;\n" }, '@/api/routes'],
    ['alias-tsconfig', { 'src/util/a.ts': "import { handle } from '@/api/routes';\nexport const a = handle;\n",
      'tsconfig.json': '{"compilerOptions": {"baseUrl": ".", "paths": {"@/*": ["src/*"]}}}\n' }, '@/api/routes'],
    ['alias-tilde', { 'src/util/a.ts': "\nimport { handle } from '~/api/routes';\n" }, '~/api/routes'],
  ];
  for (const [name, files, specifier] of aliases) {
    const { dir, report, arrow } = await utilToApi(name, files);
    const line = specifier.startsWith('~') ? 2 : 1;
    assert.equal(arrow.verdict, 'unproven', `${name}: ${arrow.detail}`);
    assert.equal(arrow.reason, 'blocked');
    assert.deepEqual(arrow.blockedBy.map((gap) => gap.cite), [`src/util/a.ts:${line}@working-tree`], name);
    assert.ok(arrow.blockedBy[0].reason.includes(specifier), arrow.blockedBy[0].reason);
    assert.notEqual(report.status, 'contradicted');

    // The same facts with no side data, as --model/--graph and MCP read them: the alias still holds it back.
    const { side } = await readWorkingSide(dir, {});
    const overScan = verifyDiagram({ text: 'flowchart LR\n  util --> api\n', source: 'up.mmd', markdown: false, model: side.model,
      facts: side.facts, gaps: side.scanGaps, files: side.files, revision: 'r', mapping: MAPPING });
    const scanned = arrowAt(overScan, 2);
    assert.equal(scanned.verdict, 'unproven', `${name} over the scan: ${scanned.detail}`);
    assert.deepEqual(scanned.blockedBy.map((gap) => gap.cite), [`src/util/a.ts:${line}@r`], name);
  }
  // A bare name no manifest declares may be a sibling package imported by name: the scan's side data holds it back too.
  const { arrow: undeclared } = await utilToApi('undeclared', { 'src/util/b.js': "export { handle } from 'shop-api/routes';\n" });
  assert.equal(undeclared.verdict, 'unproven', undeclared.detail);
  assert.deepEqual(undeclared.blockedBy.map((gap) => gap.cite), ['src/util/b.js:1@working-tree']);
  assert.match(undeclared.blockedBy[0].reason, /^import of "shop-api\/routes" at line 1 was not resolved/);
});

test('[6.114] the canonical ; style is judged arrow by arrow, and an arrow after an accDescr block is an unread line, never display', async () => {
  const { refs, main } = await fixture();
  const input = { ...inputOf(main, refs.main), source: 'x.mmd', markdown: false };
  const canonical = verifyDiagram({ ...input, text: 'graph TD;\n    web-->api;\n    api --> store ;\n' });
  assert.deepEqual(verdicts(canonical), [[2, 'proven'], [3, 'proven']]);
  assert.equal(canonical.status, 'matches');
  /** @type {Array<[string, number]>} */
  const described = [['flowchart LR\n  web --> api\n  accDescr { the shop } --> store\n', 3],
    ['flowchart LR\n  web --> api\n  accDescr {\n    the shop\n  } --> store\n', 5]];
  for (const [text, line] of described) {
    const read = verifyDiagram({ ...input, text });
    assert.deepEqual(read.blocks[0].unread.map((entry) => entry.line), [line]);
    assert.match(read.blocks[0].unread[0].reason, /holds text after the accDescr block closes/);
    assert.equal(read.status, 'unproven');
  }
});

// Row 6.117: `verify_diagram` over MCP.

/** The tool's answer, synchronous. */
const ask = (name, args, context) => /** @type {any} */ (callTool(name, args, context));

/** The session an MCP server holds over the fixture's main commit. */
async function mcpContext() {
  const { main } = await fixture();
  return { model: main.model, graph: { facts: main.facts, gaps: main.scanGaps }, files: main.files, acknowledgedGaps: [] };
}
const FIRST_BLOCK = mermaidBlocks(ARCHITECTURE_MD, { markdown: true }).blocks[0].text;
const mcpVerdicts = (answer) => JSON.parse(answer.content[1].text).blocks[0].arrows.map((arrow) => arrow.verdict);

test('[6.117] verify_diagram checks Mermaid text against the session scan and answers the text and the JSON report', async () => {
  const tool = TOOLS.find((entry) => entry.name === 'verify_diagram');
  assert.ok(tool, 'verify_diagram is not advertised');
  assert.equal(tool.inputSchema.additionalProperties, false);
  assert.deepEqual(tool.inputSchema.required, ['mermaid']);
  assert.match(tool.description, /never runs or writes anything/);
  const context = await mcpContext();

  const answer = ask('verify_diagram', { mermaid: FIRST_BLOCK }, context);
  assert.equal(answer.isError, false);
  assert.equal(answer.content.length, 2);
  assert.match(answer.content[0].text, /contradicted/);
  const report = JSON.parse(answer.content[1].text);
  assert.equal(report.source, 'diagram');
  assert.deepEqual(mcpVerdicts(answer), ['proven', 'proven', 'contradicted', 'unproven', 'unproven', 'unproven']);

  const markdown = ask('verify_diagram', { mermaid: ARCHITECTURE_MD, markdown: true }, context);
  assert.equal(markdown.isError, false);
  assert.equal(JSON.parse(markdown.content[1].text).blocks.length, 2);

  const deeper = ask('verify_diagram', { mermaid: FIRST_BLOCK, depth: 2 }, context);
  const indirect = JSON.parse(deeper.content[1].text).blocks[0].arrows.find((arrow) => arrow.line === 5);
  assert.equal(indirect.verdict, 'proven');

  const mapped = ask('verify_diagram', { mermaid: FIRST_BLOCK, mapping: { util: 'src/util', Browser: null } }, context);
  assert.equal(mapped.isError, false);
  assert.equal(JSON.parse(mapped.content[1].text).counts.contradicted, 2);
  assert.equal(report.counts.contradicted, 1);
});

test('[6.117] verify_diagram refuses a command, an unknown argument, a session without an evidence graph and a stale mapping, and keeps diagram text inert', async () => {
  const context = await mcpContext();
  const refused = (args, ctx = context) => {
    const answer = ask('verify_diagram', args, ctx);
    assert.equal(answer.isError, true, JSON.stringify(args));
    return answer.content[0].text;
  };
  assert.match(refused({ mermaid: FIRST_BLOCK, command: 'npm test' }), /command not accepted/);
  assert.match(refused({ mermaid: FIRST_BLOCK, prove: true }), /prove not accepted/);
  assert.match(refused({ mermaid: FIRST_BLOCK, path: 'x' }), /unknown argument/);
  assert.match(refused({ mermaid: FIRST_BLOCK }, { ...context, graph: null }), /no evidence graph/);
  assert.match(refused({ mermaid: '' }), /mermaid/);
  assert.match(refused({ mermaid: 'x'.repeat(200001) }), /200000/);
  assert.match(refused({ mermaid: FIRST_BLOCK, depth: 0 }), /depth/);
  assert.match(refused({ mermaid: FIRST_BLOCK, depth: 65 }), /depth/);
  assert.match(refused({ mermaid: FIRST_BLOCK, mapping: { api: 'src/gone' } }), /matches no component/);
  assert.match(refused({ mermaid: FIRST_BLOCK, mapping: { api: 5 } }), /mapping/);

  // Labels are untrusted: ESC, a C1 control, a bidi override and a quote that tries to break out show as escapes.
  const hostile = 'flowchart LR\n  a["web\u202e\u001b[2J\u009b"] --> b["api\\"]; click a call evil()"]';
  const answer = ask('verify_diagram', { mermaid: hostile }, context);
  assert.equal(answer.isError, false);
  for (const part of answer.content) {
    assert.ok(!/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202e]/.test(part.text), JSON.stringify(part.text.slice(0, 400)));
  }
  assert.ok(answer.content[0].text.includes('\\u{202E}'));
  assert.ok(answer.content[1].text.includes('\\u202e'));
  assert.ok(!answer.content.some((part) => /^\s*click\b/m.test(part.text)));

  const { dir } = await fixture();
  const status = spawnSync('git', ['status', '--porcelain'], { cwd: dir, env: gitEnv, encoding: 'utf8' });
  assert.equal(status.stdout, '');
});
