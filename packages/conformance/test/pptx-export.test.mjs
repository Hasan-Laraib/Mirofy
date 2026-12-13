// Row 6.29. Editable PowerPoint export, with no dependencies.
//
// A deck is where an architecture diagram goes to be argued about: a design
// review, an incident retro, a board slide. A picture of the diagram pasted
// into one is dead on arrival -- nobody can move a box -- so this writes real
// shapes and real connectors, bound to those shapes, that PowerPoint, Keynote,
// LibreOffice Impress and Google Slides all edit natively.
//
// Three things are proved here, in the order they would fail a user.
//
// The file must OPEN. A .pptx is a ZIP of XML parts that point at each other,
// and a reader rejects the whole deck for one dangling relationship or one
// unclosed tag. So the archive is walked byte by byte here, by a reader
// written in this test rather than by the writer checking itself, and every
// part is checked for balanced, well-formed markup and every relationship for
// a target that exists.
//
// The diagram must be EDITABLE. One shape per component, one connector per
// relationship, and each connector bound at both ends (`stCxn`/`endCxn`) to
// the shape it joins, so dragging a box drags its arrows. Positions are the
// document's own pixels at 9525 EMU each, not a re-layout.
//
// And the evidence must TRAVEL. Speaker notes carry every citation as
// file:line@revision, so a deck shown in a review can still answer "where did
// this arrow come from?". What a deck cannot hold is reported, computed from
// the document, as every other exporter does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TextDecoder, TextEncoder } from 'node:util';
import { crc32, zipStore } from '../../export/src/zip.mjs';
import { toPptx, EMU_PER_PX } from '../../export/src/pptx.mjs';
import { EXPORTERS } from '../../export/src/index.mjs';
import { resolveTokens } from '../../viewer/src/tokens/tokens.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const REVISION = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';

function document() {
  return {
    schema_version: 1,
    diagram_type: 'architecture',
    meta: {
      title: 'Checkout & "billing"',
      subtitle: 'Payments, as built',
      repository: { url: 'https://github.com/acme/checkout', revision: REVISION },
      views: [
        { id: 'pay', label: 'Payment path', focus: ['web', 'api'], note: 'Where a card is charged' },
        { id: 'data', label: 'Data at rest', focus: ['api', 'db'] },
      ],
    },
    components: [
      {
        id: 'web', type: 'frontend', label: 'Web', pos: [80, 100], size: [180, 60],
        sources: [{ path: 'web/src/main.ts', line: 12, end_line: 40 }], provenance: 'statically-derived',
      },
      { id: 'api', type: 'backend', label: 'API <prod> & "v2"', pos: [400, 100], size: [200, 80] },
      { id: 'db', type: 'database', label: 'Orders DB', pos: [720, 300], size: [160, 70] },
      { id: 'lib', type: 'module', label: 'Shared lib', pos: [400, 320], size: [180, 60] },
    ],
    boundaries: [{ kind: 'region', label: 'us-east-1', wraps: ['api', 'db'] }],
    connections: [
      { id: 'c1', from: 'web', to: 'api', label: 'calls', sources: [{ path: 'web/src/client.ts', line: 7 }] },
      { id: 'c2', from: 'api', to: 'db', label: 'writes', variant: 'dashed' },
      { id: 'c3', from: 'api', to: 'lib' },
    ],
  };
}

// --- A ZIP reader written for the test, independent of the writer. ---------

/** Walk the local headers, then check them against the central directory. */
function readZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const entries = [];
  let offset = 0;
  while (view.getUint32(offset, true) === 0x04034b50) {
    const method = view.getUint16(offset + 8, true);
    const crc = view.getUint32(offset + 14, true);
    const compressed = view.getUint32(offset + 18, true);
    const size = view.getUint32(offset + 22, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const name = decoder.decode(bytes.subarray(offset + 30, offset + 30 + nameLength));
    const start = offset + 30 + nameLength + extraLength;
    entries.push({ name, method, crc, compressed, size, offset, data: bytes.subarray(start, start + compressed) });
    offset = start + compressed;
  }
  const centralStart = offset;
  let central = 0;
  while (view.getUint32(offset, true) === 0x02014b50) {
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    assert.equal(name, entries[central]?.name, 'central directory names a different entry');
    assert.equal(localOffset, entries[central].offset, `central directory points ${name} at the wrong offset`);
    central += 1;
    offset += 46 + nameLength + extraLength + commentLength;
  }
  assert.equal(view.getUint32(offset, true), 0x06054b50, 'no end-of-central-directory record');
  return {
    entries,
    centralCount: central,
    eocdTotal: view.getUint16(offset + 10, true),
    eocdOffset: view.getUint32(offset + 16, true),
    centralStart,
    trailing: bytes.length - (offset + 22),
  };
}

function parts(bytes) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  return new Map(readZip(bytes).entries.map((entry) => [entry.name, decoder.decode(entry.data)]));
}

/**
 * Well-formedness, minus a parser: every tag closes in order, attribute values
 * are quoted, and text holds no raw `<` or bare `&`. Enough to catch the two
 * ways generated XML actually breaks -- an unescaped label and a mismatched tag.
 */
function assertWellFormed(name, xml) {
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8" standalone="yes"\?>\r?\n/, `${name}: no XML declaration`);
  const body = xml.replace(/^<\?xml[^>]*\?>\s*/, '');
  const stack = [];
  const token = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>|([^<]+)|(<)/g;
  let roots = 0;
  for (const match of body.matchAll(token)) {
    const [, closing, tag, , selfClosing, text, stray] = match;
    assert.equal(stray, undefined, `${name}: malformed tag near ${body.slice(match.index, match.index + 60)}`);
    if (text !== undefined) {
      assert.ok(!/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);)/.test(text), `${name}: bare & in text`);
      if (stack.length === 0) assert.match(text, /^\s*$/, `${name}: text outside the root element`);
      continue;
    }
    if (closing) {
      assert.equal(stack.pop(), tag, `${name}: </${tag}> closes the wrong element`);
    } else if (!selfClosing) {
      if (stack.length === 0) roots += 1;
      stack.push(tag);
    } else if (stack.length === 0) {
      roots += 1;
    }
  }
  assert.deepEqual(stack, [], `${name}: unclosed ${stack.join(' > ')}`);
  assert.equal(roots, 1, `${name}: expected exactly one root element`);
}

const shapesIn = (xml) => [...xml.matchAll(/<p:sp>[\s\S]*?<\/p:sp>/g)].map(([shape]) => shape);
const connectorsIn = (xml) => [...xml.matchAll(/<p:cxnSp>[\s\S]*?<\/p:cxnSp>/g)].map(([connector]) => connector);
const shapeNamed = (xml, name) => shapesIn(xml).find((shape) => shape.includes(`name="${name}"`));
const xfrm = (shape) => {
  const [, x, y] = /<a:off x="(-?\d+)" y="(-?\d+)"\/>/.exec(shape);
  const [, cx, cy] = /<a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(shape);
  return { x: Number(x), y: Number(y), cx: Number(cx), cy: Number(cy) };
};

test('[6.29] CRC-32 matches the standard check value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xCBF43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
});

test('[6.29] the archive walks cleanly: names, sizes, checksums and a matching central directory', () => {
  const zip = zipStore([
    { name: 'a.txt', data: 'hello' },
    { name: 'dir/b.bin', data: new Uint8Array([0, 1, 2, 255]) },
    { name: 'empty', data: '' },
  ]);
  const walked = readZip(zip);
  assert.deepEqual(walked.entries.map((entry) => entry.name), ['a.txt', 'dir/b.bin', 'empty']);
  assert.deepEqual(walked.entries.map((entry) => entry.size), [5, 4, 0]);
  for (const entry of walked.entries) {
    assert.equal(entry.method, 0, 'STORE only: no compression to get wrong');
    assert.equal(entry.compressed, entry.size);
    assert.equal(entry.crc, crc32(entry.data), `${entry.name}: checksum disagrees with its bytes`);
  }
  assert.equal(walked.centralCount, 3);
  assert.equal(walked.eocdTotal, 3);
  assert.equal(walked.eocdOffset, walked.centralStart);
  assert.equal(walked.trailing, 0);
  // Past the classic format's 16-bit count or 32-bit sizes the fields wrap
  // silently; the writer refuses rather than emit a corrupt archive.
  const many = Array.from({ length: 65536 }, (_, index) => ({ name: `f${index}`, data: '' }));
  assert.throws(() => zipStore(many), /65536 entries/);
  const huge = /** @type {any} */ ({ length: 2 ** 32 });
  assert.throws(() => zipStore([{ name: 'huge', data: huge }]), /4 GiB/);
  // Fixed timestamps, so the same document always produces the same bytes.
  assert.deepEqual(zipStore([{ name: 'a.txt', data: 'hello' }]), zipStore([{ name: 'a.txt', data: 'hello' }]));
});

test('[6.29] the package holds every part a reader needs, each well-formed and every relationship resolved', () => {
  const { content, extension } = toPptx(document(), 'architecture');
  assert.equal(extension, '.pptx');
  assert.ok(content instanceof Uint8Array);
  const files = parts(content);
  assert.equal([...files.keys()][0], '[Content_Types].xml', 'content types come first, as readers expect');
  for (const required of [
    '[Content_Types].xml', '_rels/.rels', 'ppt/presentation.xml', 'ppt/_rels/presentation.xml.rels',
    'ppt/slides/slide1.xml', 'ppt/slideLayouts/slideLayout1.xml', 'ppt/slideMasters/slideMaster1.xml',
    'ppt/theme/theme1.xml', 'ppt/notesMasters/notesMaster1.xml',
  ]) assert.ok(files.has(required), `missing ${required}`);

  for (const [name, xml] of files) assertWellFormed(name, xml);

  // Every relationship target exists, and every part has a content type.
  const types = files.get('[Content_Types].xml');
  for (const [name, xml] of files) {
    if (name.endsWith('.rels')) {
      const base = name.replace(/_rels\/[^/]*\.rels$/, '');
      for (const [, target, mode] of xml.matchAll(/Target="([^"]+)"(?: TargetMode="(\w+)")?/g)) {
        if (mode === 'External') continue;
        const resolved = path.posix.normalize(path.posix.join(base, target));
        assert.ok(files.has(resolved), `${name} points at ${resolved}, which is not in the package`);
      }
    } else if (name !== '[Content_Types].xml') {
      const extensionDefault = types.includes(`Extension="${name.split('.').pop()}"`);
      assert.ok(types.includes(`PartName="/${name}"`) || extensionDefault, `${name} has no content type`);
    }
  }
});

test('[6.29] a deck exports with editable shapes, bound connectors and evidence in the notes', () => {
  const doc = document();
  const files = parts(toPptx(doc, 'architecture').content);
  const slides = [...files.keys()].filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name));
  // A title slide, the whole diagram, then one slide per guided view.
  assert.equal(slides.length, 2 + doc.meta.views.length);
  const presentation = files.get('ppt/presentation.xml');
  assert.equal([...presentation.matchAll(/<p:sldId /g)].length, slides.length);

  const overview = files.get('ppt/slides/slide2.xml');
  for (const component of doc.components) {
    assert.ok(shapeNamed(overview, component.id), `no shape for ${component.id}`);
  }
  const componentShapes = shapesIn(overview).filter((shape) => /<p:cNvPr id="\d+" name="(web|api|db|lib)"/.test(shape));
  assert.equal(componentShapes.length, doc.components.length, 'one shape per component, no more');

  const idOf = (name) => Number(/<p:cNvPr id="(\d+)"/.exec(shapeNamed(overview, name))[1]);
  const connectors = connectorsIn(overview);
  assert.equal(connectors.length, doc.connections.length, 'one connector per connection');
  for (const connection of doc.connections) {
    const connector = connectors.find((xml) => xml.includes(`name="${connection.id}"`));
    assert.ok(connector, `no connector for ${connection.id}`);
    assert.equal(Number(/<a:stCxn id="(\d+)"/.exec(connector)?.[1]), idOf(connection.from), `${connection.id} is not bound at its start`);
    assert.equal(Number(/<a:endCxn id="(\d+)"/.exec(connector)?.[1]), idOf(connection.to), `${connection.id} is not bound at its end`);
    assert.match(connector, /<a:tailEnd type="triangle"\/>/, 'a relationship has a direction');
  }
  assert.match(connectors.find((xml) => xml.includes('name="c2"')), /<a:prstDash val="dash"\/>/, 'dashed variant lost');

  // Shape ids are unique within a slide, or the bindings above mean nothing.
  const ids = [...overview.matchAll(/<p:cNvPr id="(\d+)"/g)].map(([, id]) => id);
  assert.equal(new Set(ids).size, ids.length, 'duplicate shape ids on one slide');

  // Evidence travels in the speaker notes, as file:line@revision.
  const notes = files.get('ppt/notesSlides/notesSlide2.xml');
  assert.ok(notes.includes(`web/src/main.ts:12-40@${REVISION}`), 'component citation not in the notes');
  assert.ok(notes.includes(`web/src/client.ts:7@${REVISION}`), 'relationship citation not in the notes');
  assert.ok(notes.includes('statically-derived'), 'provenance not in the notes');
  assert.match(files.get('ppt/slides/_rels/slide2.xml.rels'), /Target="\.\.\/notesSlides\/notesSlide2\.xml"/);
});

test('[6.29] positions and sizes are the document\'s own pixels at 9525 EMU each', () => {
  assert.equal(EMU_PER_PX, 9525);
  const doc = document();
  const overview = parts(toPptx(doc, 'architecture').content).get('ppt/slides/slide2.xml');
  const web = xfrm(shapeNamed(overview, 'web'));
  for (const component of doc.components) {
    const box = xfrm(shapeNamed(overview, component.id));
    assert.equal(box.cx, component.size[0] * 9525, `${component.id} width`);
    assert.equal(box.cy, component.size[1] * 9525, `${component.id} height`);
    // The diagram is shifted as a whole to clear the slide title, never re-laid out.
    assert.equal(box.x - web.x, (component.pos[0] - 80) * 9525, `${component.id} x`);
    assert.equal(box.y - web.y, (component.pos[1] - 100) * 9525, `${component.id} y`);
  }
  // The slide is large enough to hold the diagram it carries.
  const [, cx, cy] = /<p:sldSz cx="(\d+)" cy="(\d+)"/.exec(parts(toPptx(doc, 'architecture').content).get('ppt/presentation.xml'));
  const db = xfrm(shapeNamed(overview, 'db'));
  assert.ok(Number(cx) >= db.x + db.cx && Number(cy) >= db.y + db.cy, 'the diagram runs off the slide');
});

test('[6.29] one slide per guided view, focused on that view, with its own evidence', () => {
  const doc = document();
  const files = parts(toPptx(doc, 'architecture').content);
  const pay = files.get('ppt/slides/slide3.xml');
  const data = files.get('ppt/slides/slide4.xml');
  assert.ok(pay.includes('Payment path') && pay.includes('Where a card is charged'));
  assert.ok(data.includes('Data at rest'));
  // Every component stays on the slide and stays editable; the ones outside
  // the view are faded rather than removed, so the slide still reads in context.
  for (const component of doc.components) assert.ok(shapeNamed(pay, component.id));
  assert.match(shapeNamed(pay, 'db'), /<a:alpha val="\d+"\/>/, 'an unfocused component is not faded');
  assert.doesNotMatch(shapeNamed(pay, 'web'), /<a:alpha /, 'a focused component is faded');
  // The view's notes cite what the view focuses on, and nothing else.
  const payNotes = files.get('ppt/notesSlides/notesSlide3.xml');
  assert.ok(payNotes.includes('web/src/main.ts:12-40'));
  assert.ok(payNotes.includes('web/src/client.ts:7'));
  assert.ok(!files.get('ppt/notesSlides/notesSlide4.xml').includes('web/src/main.ts'));
  // The title slide carries the pinned repository.
  const title = files.get('ppt/slides/slide1.xml');
  assert.ok(title.includes('Checkout &amp; &quot;billing&quot;') || title.includes('Checkout &amp; "billing"'));
  assert.ok(files.get('ppt/notesSlides/notesSlide1.xml').includes(`https://github.com/acme/checkout@${REVISION}`));
});

test('[6.29] labels are XML-escaped, never passed raw', () => {
  const overview = parts(toPptx(document(), 'architecture').content).get('ppt/slides/slide2.xml');
  const api = shapeNamed(overview, 'api');
  assert.ok(api.includes('<a:t>API &lt;prod&gt; &amp; &quot;v2&quot;</a:t>'), 'label not escaped');
  assert.ok(!overview.includes('API <prod>'));
  // Control characters are not legal XML 1.0 at all, escaped or not.
  const hostile = document();
  hostile.components[0].label = 'Web\u0001\u0008';
  assertWellFormed('slide2', parts(toPptx(hostile, 'architecture').content).get('ppt/slides/slide2.xml'));
  assert.ok(!parts(toPptx(hostile, 'architecture').content).get('ppt/slides/slide2.xml').includes('\u0001'));
});

test('[6.29] shapes wear the shipped light palette for their kind', () => {
  const { tokens } = resolveTokens('classic', 'light');
  const hex = (value) => value.replace('#', '').toUpperCase();
  const overview = parts(toPptx(document(), 'architecture').content).get('ppt/slides/slide2.xml');
  const outline = (shape) => /<a:ln [^>]*><a:solidFill><a:srgbClr val="([0-9A-F]{6})"/.exec(shape)[1];
  assert.equal(outline(shapeNamed(overview, 'web')), hex(tokens['--frontend-stroke']));
  assert.equal(outline(shapeNamed(overview, 'api')), hex(tokens['--backend-stroke']));
  assert.equal(outline(shapeNamed(overview, 'db')), hex(tokens['--database-stroke']));
  // The viewer draws `module` in the external colours; so does the deck.
  assert.equal(outline(shapeNamed(overview, 'lib')), hex(tokens['--external-stroke']));
  // A database is a cylinder, as it is everywhere else.
  assert.match(shapeNamed(overview, 'db'), /<a:prstGeom prst="can">/);

  // A document authored in another preset exports in that preset's colours.
  const meridian = document();
  meridian.meta.visual_preset = 'meridian';
  const meridianTokens = resolveTokens('meridian', 'light').tokens;
  const slide = parts(toPptx(meridian, 'architecture').content).get('ppt/slides/slide2.xml');
  assert.equal(outline(shapeNamed(slide, 'web')), hex(meridianTokens['--frontend-stroke']));
  // And the theme carries the same palette, so recolouring in the editor works.
  assert.ok(parts(toPptx(document(), 'architecture').content).get('ppt/theme/theme1.xml')
    .includes(`<a:accent1><a:srgbClr val="${hex(tokens['--frontend-stroke'])}"/></a:accent1>`));
});

test('[6.29] the loss report names what a deck cannot hold, and not what it carries', () => {
  const { dropped } = toPptx(document(), 'architecture');
  // Carried: citations travel in the notes, guided views as slides.
  assert.ok(!dropped.some((line) => /source citations/.test(line)), 'claims citations were lost when the notes carry them');
  assert.ok(!dropped.some((line) => /guided view/.test(line)), 'claims views were lost when each has a slide');
  // Not carried: boundary membership is a drawn rectangle, nothing more.
  assert.ok(dropped.some((line) => /boundar/.test(line)), 'boundaries lost silently');
  assert.ok(dropped.some((line) => /revision-verified links/.test(line)), 'verified links lost silently');
  // Edge labels are boxes beside the connector, not part of it.
  assert.ok(dropped.some((line) => /^2 edge label\(s\) are text boxes that do not move with their connector$/.test(line)),
    'detached edge labels not reported');

  const plain = toPptx({
    meta: { title: 'Plain' },
    components: [{ id: 'a', type: 'backend', label: 'A' }, { id: 'b', type: 'backend', label: 'B' }],
    connections: [{ from: 'a', to: 'b' }],
  }, 'architecture');
  assert.deepEqual(plain.dropped, [], 'a document with nothing to lose reports nothing lost');
});

test('[6.29] an edge to a node that is not there is left out and reported', () => {
  const doc = document();
  doc.connections.push({ id: 'ghost', from: 'api', to: 'nowhere' });
  const { content, dropped } = toPptx(doc, 'architecture');
  const overview = parts(content).get('ppt/slides/slide2.xml');
  assert.equal(connectorsIn(overview).length, 3);
  assert.ok(dropped.some((line) => /1 relationship\(s\).*not there/.test(line)));
});

test('[6.29] every diagram type exports, and the same document always gives the same bytes', () => {
  const workflow = {
    meta: { title: 'Flow' },
    nodes: [{ id: 'a', type: 'backend', label: 'A' }, { id: 'b', type: 'backend', label: 'B' }],
    edges: [{ from: 'a', to: 'b' }],
  };
  const sequence = {
    meta: { title: 'Seq' },
    participants: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
    messages: [{ from: 'a', to: 'b', label: 'hi', y: 1 }],
  };
  for (const [type, doc] of [['workflow', workflow], ['sequence', sequence], ['architecture', document()]]) {
    const files = parts(toPptx(doc, type).content);
    for (const [name, xml] of files) assertWellFormed(`${type}:${name}`, xml);
    assert.equal(connectorsIn(files.get('ppt/slides/slide2.xml')).length, 1 + (type === 'architecture' ? 2 : 0));
  }
  assert.ok(toPptx(sequence, 'sequence').dropped.some((line) => /message order/.test(line)), 'sequence order lost silently');
  assert.deepEqual(toPptx(document(), 'architecture').content, toPptx(document(), 'architecture').content);
});

test('[6.29] the export CLI writes the deck as binary, through the shared exporter map', () => {
  assert.equal(EXPORTERS.pptx, toPptx);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-pptx-'));
  const input = path.join(dir, 'in.json');
  fs.writeFileSync(input, JSON.stringify(document()));
  const out = execFileSync(process.execPath, [path.join(repoRoot, 'packages/export/bin/export.mjs'), 'pptx', 'architecture', input, '--json'], { encoding: 'utf8' });
  const receipt = JSON.parse(out);
  assert.equal(receipt.format, 'pptx');
  assert.equal(receipt.output, path.join(dir, 'in.pptx'));
  const written = new Uint8Array(fs.readFileSync(receipt.output));
  // Written as bytes: a string write would re-encode every byte above 0x7f.
  assert.deepEqual(written, toPptx(document(), 'architecture').content);
});
