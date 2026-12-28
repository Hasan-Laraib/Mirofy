// Row 6.113: the Mermaid blocks of a file, with their lines, and the boxes of a
// diagram matched to the components of a model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { diagramKind, mermaidBlocks } from '../../explain/src/verify-source.mjs';
import { matchBoxes, normaliseName, readMapping, VerifyError } from '../../explain/src/verify-match.mjs';
import { ARCHITECTURE_MD, SYNTHETIC_MODEL } from './helpers/verify-fixture.mjs';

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
