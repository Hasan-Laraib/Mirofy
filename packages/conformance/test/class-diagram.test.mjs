// Row 1.25. The class diagram.
//
// A class diagram is worth drawing only if its notation can be trusted: a
// hollow triangle that points at the subtype, or a diamond on the wrong end,
// says the opposite of the model. So the row's core test reads the SVG back:
// every relation's glyph is the one its kind calls for, on the end it belongs
// to, touching the card edge it should, and every supertype sits above its
// subtypes. From code, it builds a repository with a declaration hidden in a
// comment, a supertype nothing declares, one declared twice and a language it
// does not read, and checks each is drawn, external, a Gap or a Gap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { coreRoot } from '../src/render.mjs';
import { CLASS_METRICS, RELATION_ENDS, layoutClass, classModel, classTextWidth, memberText } from '../../core/renderers/shared/class-layout.mjs';
import { toMermaid } from '../../export/src/mermaid.mjs';
import { toDrawio, toExcalidraw } from '../../export/src/drawio.mjs';
import { toPptx } from '../../export/src/pptx.mjs';

const renderer = path.join(coreRoot, 'renderers/class/render-class.mjs');
const examples = ['payments-domain.class.json', 'relation-kinds.class.json'];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-class-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));

const example = (name) => JSON.parse(fs.readFileSync(path.join(coreRoot, 'examples', name), 'utf8'));

function render(document, name) {
  const input = path.join(tmp, `${name}.json`);
  const output = path.join(tmp, `${name}.html`);
  const copy = { ...document, meta: { ...document.meta } };
  delete copy.meta.output;
  fs.writeFileSync(input, JSON.stringify(copy));
  const result = spawnSync(process.execPath, [renderer, input, output], {
    encoding: 'utf8',
    env: { ...process.env, MIROFY_DIAGNOSTIC_FORMAT: 'json' },
    timeout: 30000,
  });
  return { ...result, html: result.status === 0 ? fs.readFileSync(output, 'utf8') : '' };
}

function diagnosticsOf(result) {
  const line = result.stderr.trim().split('\n').reverse().find((entry) => entry.startsWith('{'));
  return line ? JSON.parse(line).diagnostics : [];
}

/** Each class card's outer rect, read from the SVG. */
function cardRects(html) {
  const rects = new Map();
  const re = /<g id="node-([^"]+)"[\s\S]*?<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/g;
  for (const match of html.matchAll(re)) {
    rects.set(match[1], { x: Number(match[2]), y: Number(match[3]), width: Number(match[4]), height: Number(match[5]) });
  }
  return rects;
}

function endGroups(html) {
  const re = /<g data-edge-from="([^"]+)" data-edge-to="([^"]+)"[^>]*?data-class-relation="([^"]+)" data-class-from-end="([^"]+)" data-class-to-end="([^"]+)"[^>]*>([\s\S]*?)<\/g>/g;
  return [...html.matchAll(re)].map((m) => ({ from: m[1], to: m[2], kind: m[3], fromEnd: m[4], toEnd: m[5], body: m[6] }));
}

const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test('[1.25] a class diagram draws UML compartments, end notation and supertypes above subtypes, and exports classDiagram', () => {
  const seenKinds = new Set();
  for (const name of examples) {
    const document = example(name);
    const result = render(document, name);
    assert.equal(result.status, 0, `${name} failed:\n${result.stderr}`);
    const { html } = result;
    const rects = cardRects(html);
    const { cards, routes } = layoutClass(document);

    // Every class is a card with a name compartment, then fields, then
    // methods, each member a row in its own compartment, in order.
    for (const entry of document.classes) {
      const rect = rects.get(entry.id);
      assert.ok(rect, `${name}: no card for ${entry.id}`);
      const card = html.slice(html.indexOf(`<g id="node-${entry.id}"`));
      const body = card.slice(0, card.indexOf('\n        </g>'));
      assert.match(body, new RegExp(`data-class-kind="${entry.kind}"`));
      const fields = entry.members.filter((m) => m.kind === 'field');
      const methods = entry.members.filter((m) => m.kind === 'method');
      const fieldBlock = /data-class-compartment="fields">([\s\S]*?)<\/g>\s*<g data-class-compartment="methods">([\s\S]*)/.exec(body);
      assert.ok(fieldBlock, `${name}: ${entry.id} has no field and method compartments`);
      const rows = (block) => [...block.matchAll(/<text [^>]*>([^<]*)<\/text>/g)].map((m) => m[1].replaceAll('&lt;', '<').replaceAll('&gt;', '>'));
      assert.deepEqual(rows(fieldBlock[1]), fields.map(memberText), `${name}: ${entry.id} fields`);
      assert.deepEqual(rows(fieldBlock[2]), methods.map(memberText), `${name}: ${entry.id} methods`);
      // The kind's stereotype is printed, and an abstract name is italic.
      const stereo = { interface: '«interface', abstract: '«abstract', enum: '«enumeration' }[entry.kind];
      if (stereo) assert.ok(body.includes(stereo), `${name}: ${entry.id} has no ${stereo}» stereotype`);
      assert.equal(/data-node-label=""[^>]*font-style="italic"/.test(body), entry.kind === 'abstract', `${name}: ${entry.id} italics`);
      // Static members are underlined, abstract ones italic.
      for (const member of entry.members) {
        const text = memberText(member).replaceAll('<', '&lt;').replaceAll('>', '&gt;');
        const row = new RegExp(`<text [^>]*>${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</text>`).exec(body)[0];
        assert.equal(row.includes('underline'), Boolean(member.static), `${name}: ${entry.id}.${member.name} static`);
        assert.equal(row.includes('italic'), Boolean(member.abstract), `${name}: ${entry.id}.${member.name} abstract`);
      }
    }

    // Every relation drew the glyph its kind calls for, at the right end.
    const groups = endGroups(html);
    assert.equal(groups.length, document.relations.length, `${name}: a relation drew no end notation`);
    for (const [index, rel] of document.relations.entries()) {
      const group = groups[index];
      seenKinds.add(rel.kind);
      assert.equal(group.from, rel.from);
      assert.equal(group.to, rel.to);
      assert.equal(group.fromEnd, RELATION_ENDS[rel.kind].from, `${name}: ${rel.id} from end`);
      assert.equal(group.toEnd, RELATION_ENDS[rel.kind].to, `${name}: ${rel.id} to end`);
      const route = routes.get(index);
      // The glyph starts where the route meets the card edge.
      for (const [end, point, side] of [['from', route.points[0], route.fromSide], ['to', route.points.at(-1), route.toSide]]) {
        const rect = cards.get(rel[end]);
        assert.equal(point[1], side === 'bottom' ? rect.y + rect.height : rect.y, `${name}: ${rel.id} ${end} does not meet the card edge`);
        assert.ok(point[0] > rect.x && point[0] < rect.x + rect.width, `${name}: ${rel.id} ${end} is off its card`);
        if (RELATION_ENDS[rel.kind][end] !== 'none') {
          assert.ok(group.body.includes(`${point[0]} ${point[1]}`), `${name}: ${rel.id} ${end} glyph is not drawn at the card edge`);
        }
      }
      // Inheritance points up: the supertype's whole card is above the subtype's.
      if (rel.kind === 'extends' || rel.kind === 'implements') {
        const parent = rects.get(rel.to);
        const child = rects.get(rel.from);
        assert.ok(parent.y + parent.height < child.y, `${name}: ${rel.to} is not above ${rel.from}`);
        assert.equal(route.toSide, 'bottom', `${name}: ${rel.id}'s triangle is not on the supertype's bottom edge`);
      }
      // Dashed exactly for implements and dependency.
      const pathTag = new RegExp(`<path data-edge-from="${rel.from}" data-edge-to="${rel.to}"[^>]*data-edge-id="${rel.id}"[^>]*>`).exec(html)[0];
      assert.equal(/stroke-dasharray: 6 4/.test(pathTag), RELATION_ENDS[rel.kind].dashed, `${name}: ${rel.id} dash`);
      if (!RELATION_ENDS[rel.kind].dashed) assert.match(pathTag, /style="stroke-dasharray: none"/, `${name}: ${rel.id} is solid whatever its provenance`);
    }
    // Multiplicities are drawn as text, one per declared end.
    const declared = document.relations.flatMap((r) => [r.fromCardinality, r.toCardinality]).filter(Boolean).length;
    assert.equal((html.match(/data-class-multiplicity="/g) ?? []).length, declared, `${name}: multiplicities`);

    // No two cards overlap.
    const list = [...rects.values()];
    for (let i = 0; i < list.length; i += 1) for (let j = i + 1; j < list.length; j += 1) assert.ok(!overlaps(list[i], list[j]), `${name}: cards overlap`);
  }
  assert.deepEqual([...seenKinds].sort(), ['aggregation', 'association', 'composition', 'dependency', 'extends', 'implements']);

  // Mermaid: classDiagram grammar, inheritance written supertype first, the
  // diamond on the whole, multiplicities quoted on their ends.
  const mermaid = toMermaid(example('relation-kinds.class.json'), 'class');
  const lines = mermaid.content.split('\n');
  assert.equal(lines[1], 'classDiagram');
  for (const expected of [
    '  Shape <|.. Figure',
    '  Figure <|-- Polygon',
    '  Polygon *-- "3..*" Point',
    '  Canvas "1" o-- "0..*" Figure',
    '  Canvas --> Renderer : draws with',
    '  Renderer ..> Color',
    '    <<interface>>',
    '    +draw()* void',
    '    +RED$',
    // Mermaid refuses a comma inside ~...~: it becomes U+201A, and is counted.
    '    -Map~String\u201aList~Figure~~ layers',
  ]) assert.ok(lines.includes(expected), `Mermaid is missing ${JSON.stringify(expected)}:\n${mermaid.content}`);
  for (const line of lines) {
    for (const generic of line.matchAll(/~[^~\s]*~/g)) assert.ok(!generic[0].includes(','), `a comma inside a Mermaid generic: ${line}`);
  }
  assert.ok(mermaid.dropped.some((line) => /1 member\(s\) have a comma .*U\+201A/.test(line)), mermaid.dropped.join('\n'));
});

test('class: the derived layout is the same bytes twice, and exporters draw it', () => {
  const document = example('payments-domain.class.json');
  const a = layoutClass(document);
  const b = layoutClass(document);
  assert.deepEqual([...a.cards.values()].map((c) => [c.id, c.x, c.y, c.width, c.height]), [...b.cards.values()].map((c) => [c.id, c.x, c.y, c.width, c.height]));
  assert.deepEqual([...a.routes], [...b.routes]);

  const drawio = toDrawio(document, 'class');
  // UML boxes as plain text: a generic type survives exactly as written.
  assert.match(drawio.content, /value="- entries: List&lt;LedgerEntry&gt;" style="text;[^"]*html=0;/);
  assert.match(drawio.content, /value="«abstract»&#xa;Payment" style="swimlane;fontStyle=3;/);
  assert.match(drawio.content, /id="ledger-entries" [^>]*style="[^"]*startArrow=diamondThin;startFill=1;/);
  assert.match(drawio.content, /id="card-extends" [^>]*style="[^"]*endArrow=block;endFill=0;/);
  assert.match(drawio.content, /id="card-implements" [^>]*style="[^"]*endArrow=block;endFill=0;endSize=14;dashed=1;/);
  assert.match(drawio.content, /id="ledger-entries__to" value="\*"/);
  const card = a.cards.get('Payment');
  assert.match(drawio.content, new RegExp(`<mxGeometry x="${card.x}" y="${card.y}" width="${card.width}" height="${card.height}"`));

  const excalidraw = toExcalidraw(document, 'class');
  assert.ok(excalidraw.dropped.some((line) => /UML end notation is not drawn/.test(line)));
  assert.ok(excalidraw.dropped.some((line) => /member\(s\) \(fields and methods\) are not drawn/.test(line)));
  assert.match(excalidraw.content, /"text": "composition \[1\] — \[\*\]"/);
  // Each card says what kind of class it is, as draw.io's does.
  const texts = JSON.parse(excalidraw.content).elements.filter((e) => e.type === 'text').map((e) => e.text);
  assert.ok(texts.includes('«abstract»\nPayment'), texts.join(' | '));
  for (const entry of document.classes.filter((c) => c.kind !== 'class' || c.external || c.stereotype)) {
    assert.ok(texts.some((t) => t.endsWith(`\n${entry.label}`) && t.startsWith('«')), `Excalidraw lost ${entry.label}'s stereotype`);
  }
  const pptx = toPptx(document, 'class');
  assert.ok(pptx.dropped.some((line) => /UML end notation is not drawn: each of 6 relation/.test(line)));
});

test('class: an empty model and a one-class model render; long generic and CJK names fit their compartments', () => {
  const empty = render({ schema_version: 1, diagram_type: 'class', meta: { title: 'Nothing yet' }, classes: [], relations: [] }, 'empty');
  assert.equal(empty.status, 0, empty.stderr);
  const one = {
    schema_version: 1,
    diagram_type: 'class',
    meta: { title: 'One class', locale: 'ja' },
    classes: [{
      id: 'Cache',
      label: '注文キャッシュ OrderCache 订单缓存',
      kind: 'class',
      members: [
        { name: 'entries', type: 'Map<String, List<Map<String, Optional<Foo>>>>', visibility: '-', kind: 'field' },
        { name: '取得する', type: 'Optional<注文>', visibility: '+', kind: 'method' },
      ],
    }],
    relations: [],
  };
  const result = render(one, 'one');
  assert.equal(result.status, 0, result.stderr);
  const { cards } = layoutClass(one);
  const card = cards.get('Cache');
  for (const member of one.classes[0].members) {
    assert.ok(classTextWidth(memberText(member), CLASS_METRICS.memberFont) + 2 * CLASS_METRICS.padX <= card.width,
      `${member.name} is wider than its compartment`);
  }
  assert.ok(classTextWidth(one.classes[0].label, CLASS_METRICS.labelFont) + 2 * CLASS_METRICS.padX + CLASS_METRICS.sigilRoom <= card.width);
  // The localized accessible name reaches the artifact.
  assert.match(result.html, /aria-label="[^"]*クラス/);
});

test('class: an inheritance cycle or an undeclared class is a coded diagnostic, not a hang or a dropped line', () => {
  const document = example('payments-domain.class.json');
  document.relations.push({ id: 'loop', from: 'Payment', to: 'CardPayment', kind: 'extends' });
  document.relations.push({ id: 'ghost', from: 'Ledger', to: 'Journal', kind: 'association' });
  const started = Date.now();
  const result = render(document, 'cycle');
  assert.ok(Date.now() - started < 20000, 'a cycle took too long to report');
  assert.notEqual(result.status, 0, 'a cyclic model rendered');
  const codes = diagnosticsOf(result).map((d) => d.code).sort();
  assert.deepEqual(codes, ['class/inheritance-cycle', 'class/relation-unknown-class']);
  // Self-inheritance is the shortest cycle.
  const self = classModel({ classes: [{ id: 'A', label: 'A', kind: 'class' }], relations: [{ id: 's', from: 'A', to: 'A', kind: 'extends' }] });
  assert.deepEqual(self.problems.map((p) => p.code), ['class/inheritance-cycle']);
});

test('class: a 200-class model lays out in seconds with no overlapping cards and every parent above its children', () => {
  const classes = [];
  const relations = [];
  for (let i = 0; i < 200; i += 1) {
    classes.push({ id: `C${i}`, label: `Class${i}`, kind: i % 10 === 0 ? 'interface' : 'class', members: [{ name: 'run', type: 'void', visibility: '+', kind: 'method' }] });
    if (i > 0 && i % 7 !== 0) relations.push({ id: `r${i}`, from: `C${i}`, to: `C${Math.floor((i - 1) / 3)}`, kind: 'extends' });
    if (i % 9 === 0 && i > 20) relations.push({ id: `a${i}`, from: `C${i}`, to: `C${i - 13}`, kind: 'dependency' });
  }
  const document = { schema_version: 1, diagram_type: 'class', meta: { title: 'Large' }, classes, relations };
  const started = Date.now();
  const { cards, model } = layoutClass(document);
  assert.ok(Date.now() - started < 5000, `layout took ${Date.now() - started}ms`);
  assert.equal(model.problems.length, 0);
  const list = [...cards.values()];
  for (let i = 0; i < list.length; i += 1) for (let j = i + 1; j < list.length; j += 1) assert.ok(!overlaps(list[i], list[j]), `${list[i].id} overlaps ${list[j].id}`);
  for (const r of relations) {
    if (r.kind !== 'extends') continue;
    const parent = cards.get(r.to);
    assert.ok(parent.y + parent.height < cards.get(r.from).y, `${r.to} is not above ${r.from}`);
  }
  const result = render(document, 'large');
  assert.equal(result.status, 0, result.stderr.slice(-2000));
});

// From code: `mirofy class <repo>` reads supertype clauses, lexically, from
// four language families, and cites each at the pinned revision.
function write(root, file, content) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), content);
}

test('[1.25] mirofy class reads supertypes from TS, Java, Kotlin and C-sharp declarations, citing each line at the pinned revision', () => {
  const repo = path.join(tmp, 'shapes');
  write(repo, 'src/shape.ts', [
    '// class Ghost extends Nothing {}',
    'const note = "class Fake extends Str {}";',
    'export interface Shape { area(): number }',
    'export abstract class Base<T extends { id: string }>',
    '  extends EventEmitter implements Shape {',
    '}',
    'export class Circle extends Base<Circle> {}',
    'export class Mixed extends mixin(Base) {}',
    'export class Twice extends Config {}',
    '',
  ].join('\n'));
  write(repo, 'src/a/config.ts', 'export class Config {}\n');
  write(repo, 'src/b/config.ts', 'export class Config {}\n');
  write(repo, 'java/Repo.java', [
    '/* class Hidden extends Nope {} */',
    'public abstract class Repo<T> extends Base implements java.io.Closeable {',
    '  Class<?> type = String.class;',
    '}',
    'interface Store extends Iterable<String> {}',
    '',
  ].join('\n'));
  write(repo, 'kt/Animal.kt', [
    'open class Animal(val name: String)',
    'interface Pet',
    'class Dog(name: String) : Animal(name), Pet',
    'class Cat : Runnable',
    '',
  ].join('\n'));
  write(repo, 'cs/Account.cs', [
    'public interface IAccount : IDisposable { }',
    'public partial class Account : Entity, IAccount where T : class',
    '{',
    '}',
    'public enum Kind : int { A }',
    '',
  ].join('\n'));
  write(repo, 'tools/build.py', 'class Builder(object):\n    pass\n');
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  git('init', '-q');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('remote', 'add', 'origin', 'git@github.com:acme/shapes.git');
  git('add', '.');
  git('commit', '-q', '-m', 'initial');
  const revision = git('rev-parse', 'HEAD');
  // Uncommitted: not at the revision, so not read there.
  write(repo, 'src/later.ts', 'export class Later extends Circle {}\n');

  const out = path.join(tmp, 'class-out');
  const html = path.join(out, 'class.html');
  const result = spawnSync(process.execPath, [
    path.join(coreRoot, 'bin/mirofy.mjs'), 'class', repo, html, '--out', out, '--revision', revision,
  ], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const document = JSON.parse(fs.readFileSync(path.join(out, 'class.json'), 'utf8'));
  assert.deepEqual(document.meta.repository, { url: 'https://github.com/acme/shapes', revision });

  const byLabel = new Map(document.classes.map((c) => [c.label, c]));
  const labels = document.classes.map((c) => c.label).sort();
  assert.deepEqual(labels, [
    'Account', 'Animal', 'Base', 'Base', 'Cat', 'Circle', 'Config', 'Config', 'Dog', 'EventEmitter', 'IAccount',
    'IDisposable', 'Iterable', 'Kind', 'Mixed', 'Pet', 'Repo', 'Shape', 'Store', 'Twice', 'java.io.Closeable',
  ].sort(), 'comments, strings and uncommitted files declare nothing');
  for (const ghost of ['Ghost', 'Fake', 'Hidden', 'Later', 'Builder']) assert.ok(!byLabel.has(ghost), `${ghost} was read`);
  const sources = (label) => document.classes.filter((c) => c.label === label).map((c) => c.sources?.[0]);
  assert.deepEqual(sources('Circle'), [{ path: 'src/shape.ts', line: 7, label: 'declaration' }]);
  assert.equal(byLabel.get('Shape').kind, 'interface');
  assert.equal(byLabel.get('Repo').kind, 'abstract');
  assert.equal(byLabel.get('Kind').kind, 'enum');
  // A supertype nothing declares becomes an external class, named where it was seen.
  assert.equal(byLabel.get('EventEmitter').external, true);
  assert.equal(byLabel.get('java.io.Closeable').kind, 'interface');
  assert.deepEqual(byLabel.get('EventEmitter').sources, [{ path: 'src/shape.ts', line: 5, label: 'named here' }]);

  const name = new Map(document.classes.map((c) => [c.id, c]));
  const edges = document.relations.map((r) => `${name.get(r.from).label} ${r.kind} ${name.get(r.to).label} @${r.sources[0].path}:${r.sources[0].line}`).sort();
  assert.deepEqual(edges, [
    'Account implements IAccount @cs/Account.cs:2',
    'Base extends EventEmitter @src/shape.ts:5',
    'Base implements Shape @src/shape.ts:5',
    'Circle extends Base @src/shape.ts:7',
    'Dog extends Animal @kt/Animal.kt:3',
    'Dog implements Pet @kt/Animal.kt:3',
    'IAccount extends IDisposable @cs/Account.cs:1',
    'Repo extends Base @java/Repo.java:2',
    'Repo implements java.io.Closeable @java/Repo.java:2',
    'Store extends Iterable @java/Repo.java:5',
  ]);
  // The Java Base is TypeScript's? No: families do not cross, so Java's
  // `extends Base` is an external Base, not the TS class.
  assert.equal(document.classes.filter((c) => c.label === 'Base').map((c) => Boolean(c.external)).sort().join(), 'false,true');

  const gaps = document.gaps.map((gap) => `${gap.kind} ${gap.path}`).sort();
  assert.deepEqual(gaps, [
    'members-not-read .',
    'unresolved-parent cs/Account.cs:2',
    'unresolved-parent kt/Animal.kt:4',
    'unresolved-parent src/shape.ts:8',
    'unresolved-parent src/shape.ts:9',
    'unsupported-language .',
  ]);
  const detail = Object.fromEntries(document.gaps.map((gap) => [`${gap.kind} ${gap.path}`, gap.detail]));
  assert.match(detail['unresolved-parent src/shape.ts:9'], /names 2 declarations/);
  assert.match(detail['unresolved-parent kt/Animal.kt:4'], /Kotlin syntax does not say/);
  assert.match(detail['unresolved-parent cs/Account.cs:2'], /Entity .*C# syntax does not say/);
  assert.match(detail['unsupported-language .'], /^1 Python file not read/);

  // The render verified every citation at the revision, and shows the gaps.
  const artifact = fs.readFileSync(html, 'utf8');
  assert.match(artifact, new RegExp(revision));
  assert.match(artifact, /Not read/);
  assert.match(artifact, /fields and methods are not read from source/);
  assert.match(artifact, /stroke-dasharray: 5 3/, 'external classes are drawn dashed');

  // A cap cuts the least connected first and records the cut.
  const capped = spawnSync(process.execPath, [
    path.join(coreRoot, 'bin/mirofy.mjs'), 'class', repo, path.join(out, 'capped.html'), '--out', path.join(out, 'capped'), '--max-classes', '5',
  ], { encoding: 'utf8' });
  assert.equal(capped.status, 0, capped.stderr);
  const small = JSON.parse(fs.readFileSync(path.join(out, 'capped', 'class.json'), 'utf8'));
  assert.equal(small.classes.length, 5);
  assert.ok(small.gaps.some((gap) => gap.kind === 'node-cap' && /at most 5 classes/.test(gap.detail)));
  assert.match(small.meta.subtitle, /in the working tree/);
  assert.equal(small.classes.some((c) => c.sources), false, 'unpinned, nothing is cited');
});

test('class: from code, provenance does not redraw the notation: extends stays solid, an in-repo card undashed', () => {
  // The viewer dashes every statically-derived stroke. In a class diagram a
  // dash means implements, dependency or external, so class elements opt out
  // inline (a style attribute outranks the stylesheet's selector).
  const document = example('relation-kinds.class.json');
  for (const rel of document.relations) rel.provenance = 'statically-derived';
  for (const entry of document.classes) entry.provenance = 'statically-derived';
  const result = render(document, 'provenance');
  assert.equal(result.status, 0, result.stderr);
  const { html } = result;
  assert.match(html, /\[data-provenance="statically-derived"\] \{ stroke-dasharray: 7 3; \}/, 'the rule this guards against is still there');
  const extendsRel = document.relations.find((r) => r.kind === 'extends');
  const tag = new RegExp(`<path data-edge-from="${extendsRel.from}" data-edge-to="${extendsRel.to}"[^>]*data-edge-id="${extendsRel.id}"[^>]*>`).exec(html)[0];
  assert.match(tag, /data-provenance="statically-derived"/);
  assert.match(tag, /style="stroke-dasharray: none"/, 'extends is solid');
  const node = new RegExp(`<g id="node-${extendsRel.to}"[^>]*>[\\s\\S]*?<rect [^>]*class="c-(?!mask)[^>]*>`).exec(html)[0];
  assert.match(node, /data-provenance="statically-derived"/);
  assert.match(node, /<g [^>]*style="stroke-dasharray: none"/, 'the card group does not inherit a dash');
  assert.match(node, /<rect [^>]*style="stroke-dasharray: none"/, 'an in-repo card is not dashed');
});

test('class: from code, an inheritance cycle is a recorded gap, and a clean checkout is cited at HEAD', () => {
  const repo = path.join(tmp, 'cycle');
  write(repo, 'A.java', 'class A extends B {}\nclass B extends A {}\nclass C extends A {}\n');
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  git('init', '-q');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  // A CI checkout often keeps a token in the remote; it must never reach the page.
  git('remote', 'add', 'origin', 'https://ci-user:secret-token-123@example.com/acme/cycle.git');
  git('add', '.');
  git('commit', '-q', '-m', 'initial');
  const head = git('rev-parse', 'HEAD');
  const out = path.join(tmp, 'cycle-out');
  const result = spawnSync(process.execPath, [
    path.join(coreRoot, 'bin/mirofy.mjs'), 'class', repo, path.join(out, 'class.html'), '--out', out,
  ], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /at .*\.mjs:\d+/, 'no stack trace');
  const document = JSON.parse(fs.readFileSync(path.join(out, 'class.json'), 'utf8'));
  const cycles = document.gaps.filter((gap) => gap.kind === 'inheritance-cycle');
  assert.equal(cycles.length, 1);
  assert.match(cycles[0].detail, /would close an inheritance cycle/);
  assert.equal(document.relations.length, 2);
  // Nothing uncommitted: the working tree is HEAD, so it is cited there.
  assert.deepEqual(document.meta.repository, { url: 'https://example.com/acme/cycle', revision: head });
  for (const file of fs.readdirSync(out, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name)) {
    assert.doesNotMatch(fs.readFileSync(path.join(out, file), 'utf8'), /secret-token-123|ci-user/, `${file} carries the remote's credentials`);
  }
  assert.doesNotMatch(result.stdout + result.stderr, /secret-token-123/);
  assert.ok(document.classes.every((c) => c.sources?.[0]?.path === 'A.java'));
  assert.doesNotMatch(document.meta.subtitle, /not cited/);

  // One uncommitted change and it is the working tree again, uncited.
  write(repo, 'D.java', 'class D extends C {}\n');
  const dirty = spawnSync(process.execPath, [
    path.join(coreRoot, 'bin/mirofy.mjs'), 'class', repo, path.join(out, 'dirty.html'), '--out', path.join(out, 'dirty'),
  ], { encoding: 'utf8' });
  assert.equal(dirty.status, 0, dirty.stderr);
  const unpinned = JSON.parse(fs.readFileSync(path.join(out, 'dirty', 'class.json'), 'utf8'));
  assert.equal(unpinned.meta.repository, undefined);
  assert.match(unpinned.meta.subtitle, /in the working tree/);
});
